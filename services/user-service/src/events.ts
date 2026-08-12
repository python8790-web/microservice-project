import { connect, NatsConnection, StringCodec, JetStreamClient } from "nats";

const sc = StringCodec();

let nc: NatsConnection | null = null;
let js: JetStreamClient | null = null;

const STREAM_NAME = "USER_EVENTS";
const SUBJECT_PREFIX = "user.events";

/**
 * Connects to NATS with credentials and ensures the JetStream stream that
 * backs our user-lifecycle events exists. JetStream gives us at-least-once,
 * persistent delivery instead of plain fire-and-forget pub/sub, so events
 * survive a broker restart or a temporarily offline consumer.
 */
export async function initEvents(): Promise<void> {
  const servers = process.env.NATS_URL ?? "nats://localhost:4222";
  const user = process.env.NATS_USER;
  const pass = process.env.NATS_PASSWORD;

  nc = await connect({
    servers,
    user,
    pass,
    name: "user-service",
    reconnect: true,
    maxReconnectAttempts: -1, // retry forever
  });

  js = nc.jetstream();
  const jsm = await nc.jetstreamManager();

  // Idempotent: create the stream if it doesn't exist yet, otherwise reuse it.
  try {
    await jsm.streams.info(STREAM_NAME);
  } catch {
    await jsm.streams.add({
      name: STREAM_NAME,
      subjects: [`${SUBJECT_PREFIX}.>`],
      retention: "limits" as any,
      max_age: 7 * 24 * 60 * 60 * 1_000_000_000, // 7 days, in nanoseconds
    });
  }

  nc.closed().then((err) => {
    if (err) {
      console.error("[events] NATS connection closed with error:", err);
    }
  });

  console.log(`[events] connected to NATS at ${servers}, stream "${STREAM_NAME}" ready`);
}

export interface UserCreatedEvent {
  type: "user.created";
  userId: string;
  name: string;
  email: string;
  occurredAt: string;
}

/**
 * Publishes an event to JetStream and waits for the broker's ack before
 * returning, so the caller knows the message was durably stored rather than
 * just handed off in memory.
 */
export async function publishUserCreated(event: Omit<UserCreatedEvent, "type" | "occurredAt">): Promise<void> {
  if (!js) {
    throw new Error("Events not initialized. Call initEvents() before publishing.");
  }

  const payload: UserCreatedEvent = {
    type: "user.created",
    occurredAt: new Date().toISOString(),
    ...event,
  };

  const ack = await js.publish(`${SUBJECT_PREFIX}.user.created`, sc.encode(JSON.stringify(payload)), {
    msgID: `user.created.${event.userId}`, // dedupe key, protects against double-publish on retry
  });

  console.log(`[events] published user.created for ${event.userId}, seq=${ack.seq}`);
}

export async function closeEvents(): Promise<void> {
  if (nc) {
    await nc.drain();
  }
}
