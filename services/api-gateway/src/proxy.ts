import { FastifyReply, FastifyRequest } from "fastify";

/**
 * Forwards the incoming request to a downstream service and relays its
 * response back untouched. Kept deliberately simple (no external proxy
 * library) so the auth/rate-limit boundary above it is easy to reason
 * about: every proxied call already passed through the gateway's hooks.
 */
export async function forwardTo(
  targetBaseUrl: string,
  targetPath: string,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const url = new URL(targetPath, targetBaseUrl);

  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (request.headers.authorization) {
    headers.authorization = request.headers.authorization;
  }

  const hasBody = request.method !== "GET" && request.method !== "HEAD";

  try {
    const response = await fetch(url, {
      method: request.method,
      headers,
      body: hasBody ? JSON.stringify(request.body ?? {}) : undefined,
    });

    const contentType = response.headers.get("content-type") ?? "";
    const payload = contentType.includes("application/json")
      ? await response.json()
      : await response.text();

    reply.status(response.status).send(payload);
  } catch (err) {
    request.log.error({ err, targetBaseUrl, targetPath }, "downstream service unreachable");
    reply.status(502).send({ error: "Upstream service unavailable" });
  }
}
