import { FastifyReply, FastifyRequest } from "fastify";
import jwt from "jsonwebtoken";

const JWT_SECRET = process.env.JWT_SECRET;

if (!JWT_SECRET) {
  throw new Error("JWT_SECRET environment variable is required");
}

/**
 * preHandler hook that gates protected routes. The gateway is the single
 * point of authentication for downstream services: requests only reach
 * user-service / notification-service once a valid JWT has already been
 * checked here, and the verified subject is attached to the request so
 * handlers don't have to re-parse the token.
 */
export async function requireAuth(request: FastifyRequest, reply: FastifyReply) {
  const authHeader = request.headers.authorization;

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return reply.status(401).send({ error: "Missing or invalid Authorization header" });
  }

  try {
    const token = authHeader.slice("Bearer ".length);
    const payload = jwt.verify(token, JWT_SECRET as string);
    (request as any).user = payload;
  } catch {
    return reply.status(401).send({ error: "Invalid or expired token" });
  }
}
