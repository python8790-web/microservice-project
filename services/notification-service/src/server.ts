import "dotenv/config";
import Fastify from "fastify";
import { initEventConsumer, closeEventConsumer } from "./events.js";
import { listNotifications } from "./store.js";

const app = Fastify({ logger: true });

app.get("/health", async () => {
  return { status: "ok", service: "notification-service" };
});

// Exposed mainly for demos/tests: lets you confirm an event from
// user-service was actually consumed and "sent".
app.get("/notifications", async () => {
  return listNotifications();
});

const start = async () => {
  try {
    await initEventConsumer();

    const port = Number(process.env.PORT ?? 3002);
    await app.listen({ port, host: "0.0.0.0" });
  } catch (error) {
    app.log.error(error);
    process.exit(1);
  }
};

const shutdown = async () => {
  app.log.info("shutting down notification-service...");
  await closeEventConsumer();
  await app.close();
  process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

start();
