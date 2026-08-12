import { connect, NatsConnection, StringCodec, AckPolicy, DeliverPolicy } from "nats";
import { z } from "zod";
import { recordNotification } from "./store.js";

const sc = StringCodec();

const STREAM_NAME = "USER_EVENTS";
const SUBJECT = "user.events.user.created";
const DURABLE_NAME = "notification-service-user-created";

const userCreatedEventSchema = z.object({
  type: z.literal("user.created"),
  userId: z.string().uuid(),
  name: z.string(),
  email: z.string().email(),
  occurredAt: z.string(),
});

let nc: NatsConnection | null = null;

/**
 * Simulates dispatching a welcome notification. In a real deployment this
 * would call an email/SMS/push provider; here we log it and keep an
 * in-memory record so the /notifications endpoint can prove delivery.
 */
async function sendWelcomeNotification(userId: string, name: string, email: string): Promise<void> {
  console.log(`[notification] sending welcome email to ${email} (user ${userId})`);
  recordNotification({
    userId,
    channel: "email",
    message: `Welcome, ${name}! Your account has been created.`,
    sentAt: new Date().toISOString(),
  });
}

/**
 * Connects to NATS and starts a durable JetStream pull consumer. Durable +
 * explicit ack means: if this service is down when an event is published,
 * it will still receive it on reconnect (nothing is lost), and if
 * processing throws, the message is redelivered instead of silently
 * dropped.
 */
export async function initEventConsumer(): Promise<void> {
  const servers = process.env.NATS_URL ?? "nats://localhost:4222";
  const user = process.env.NATS_USER;
  const pass = process.env.NATS_PASSWORD;

  nc = await connect({
    servers,
    user,
    pass,
    name: "notification-service",
    reconnect: true,
    maxReconnectAttempts: -1,
  });

  const jsm = await nc.jetstreamManager();
  const js = nc.jetstream();

  // Stream is created by user-service on startup; if notification-service
  // starts first, ensure it exists here too (idempotent create).
  try {
    await jsm.streams.info(STREAM_NAME);
  } catch {
    await jsm.streams.add({
      name: STREAM_NAME,
      subjects: ["user.events.>"],
    });
  }

  await jsm.consumers.add(STREAM_NAME, {
    durable_name: DURABLE_NAME,
    ack_policy: AckPolicy.Explicit,
    deliver_policy: DeliverPolicy.All,
    filter_subject: SUBJECT,
    max_deliver: 5, // give up (and let it land in a dead-letter-able state) after 5 attempts
    ack_wait: 30 * 1_000_000_000, // 30s in nanoseconds
  }).catch(() => {
    // consumer already exists — fine, we'll just bind to it
  });

  const consumer = await js.consumers.get(STREAM_NAME, DURABLE_NAME);

  console.log(`[events] notification-service subscribed to "${SUBJECT}" via durable consumer "${DURABLE_NAME}"`);

  // Long-running pull loop. Runs for the lifetime of the process.
  (async () => {
    while (true) {
      try {
        const messages = await consumer.consume();
        for await (const msg of messages) {
          try {
            const raw = JSON.parse(sc.decode(msg.data));
            const event = userCreatedEventSchema.parse(raw);
            await sendWelcomeNotification(event.userId, event.name, event.email);
            msg.ack();
          } catch (err) {
            console.error("[events] failed to process message, will be redelivered:", err);
            msg.nak(); // negative-ack -> broker redelivers per ack_wait/max_deliver
          }
        }
      } catch (err) {
        console.error("[events] consume loop error, retrying in 3s:", err);
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  })();
}

export async function closeEventConsumer(): Promise<void> {
  if (nc) {
    await nc.drain();
  }
}
