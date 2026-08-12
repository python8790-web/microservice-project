import "dotenv/config";
import Fastify from "fastify";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import { requireAuth } from "./auth.js";
import { forwardTo } from "./proxy.js";

const USER_SERVICE_URL = process.env.USER_SERVICE_URL ?? "http://localhost:3001";
const NOTIFICATION_SERVICE_URL = process.env.NOTIFICATION_SERVICE_URL ?? "http://localhost:3002";

const app = Fastify({ logger: true });

async function registerPlugins() {
  await app.register(helmet);
  await app.register(cors, { origin: true });
  await app.register(rateLimit, {
    max: Number(process.env.RATE_LIMIT_MAX ?? 100),
    timeWindow: process.env.RATE_LIMIT_WINDOW ?? "1 minute",
  });
}

function registerRoutes() {
  // Gateway's own liveness check, plus a best-effort view of downstream health.
  app.get("/health", async () => {
    const check = async (base: string) => {
      try {
        const res = await fetch(new URL("/health", base));
        return res.ok ? "ok" : "unhealthy";
      } catch {
        return "unreachable";
      }
    };

    return {
      status: "ok",
      service: "api-gateway",
      downstream: {
        "user-service": await check(USER_SERVICE_URL),
        "notification-service": await check(NOTIFICATION_SERVICE_URL),
      },
    };
  });

  // --- Public routes ------------------------------------------------
  app.post("/api/auth/register", (request, reply) => forwardTo(USER_SERVICE_URL, "/users", request, reply));
  app.post("/api/auth/login", (request, reply) => forwardTo(USER_SERVICE_URL, "/auth/login", request, reply));

  // --- Protected routes (JWT required) -------------------------------
  app.get("/api/users/me", { preHandler: requireAuth }, (request, reply) =>
    forwardTo(USER_SERVICE_URL, "/users/me", request, reply),
  );

  app.get("/api/notifications", { preHandler: requireAuth }, (request, reply) =>
    forwardTo(NOTIFICATION_SERVICE_URL, "/notifications", request, reply),
  );
}

const start = async () => {
  try {
    await registerPlugins();
    registerRoutes();

    const port = Number(process.env.PORT ?? 3000);
    await app.listen({ port, host: "0.0.0.0" });
  } catch (error) {
    app.log.error(error);
    process.exit(1);
  }
};

start();
