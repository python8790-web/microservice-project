import "dotenv/config";
import Fastify from "fastify";
import bcrypt from "bcrypt";
import { createUserSchema, loginSchema } from "./schemas/user.schema.js";
import { prisma } from "./prisma.js";
import { signToken, verifyToken } from "./auth.js";
import { initEvents, publishUserCreated, closeEvents } from "./events.js";

const app = Fastify({
  logger: true,
});

app.get("/health", async () => {
  return {
    status: "ok",
    service: "user-service",
  };
});

// --- Register ---------------------------------------------------------
app.post("/users", async (request, reply) => {
  const result = createUserSchema.safeParse(request.body);

  if (!result.success) {
    return reply.status(400).send({
      error: "Validation failed",
      details: result.error.issues.map((issue) => ({
        field: issue.path.join("."),
        message: issue.message,
      })),
    });
  }

  const { name, email, password } = result.data;
  const normalizedEmail = email.toLowerCase().trim();

  const existingUser = await prisma.user.findUnique({
    where: { email: normalizedEmail },
  });

  if (existingUser) {
    return reply.status(409).send({
      error: "User with this email already exists",
    });
  }

  const passwordHash = await bcrypt.hash(password, 12);

  const user = await prisma.user.create({
    data: {
      name,
      email: normalizedEmail,
      passwordHash,
    },
  });

  // Fire the domain event *after* the row is committed. If the broker is
  // briefly unavailable we log and continue rather than failing the HTTP
  // request — the user record is the source of truth, the event is a
  // side-effect notification-service consumes asynchronously.
  try {
    await publishUserCreated({
      userId: user.id,
      name: user.name,
      email: user.email,
    });
  } catch (err) {
    app.log.error({ err }, "failed to publish user.created event");
  }

  return reply.status(201).send({
    id: user.id,
    name: user.name,
    email: user.email,
  });
});

// --- Login --------------------------------------------------------------
app.post("/auth/login", async (request, reply) => {
  const result = loginSchema.safeParse(request.body);

  if (!result.success) {
    return reply.status(400).send({
      error: "Validation failed",
      details: result.error.issues.map((issue) => ({
        field: issue.path.join("."),
        message: issue.message,
      })),
    });
  }

  const { email, password } = result.data;
  const normalizedEmail = email.toLowerCase().trim();

  const user = await prisma.user.findUnique({ where: { email: normalizedEmail } });

  // Same generic error whether the email is unknown or the password is
  // wrong, so we don't leak which emails are registered.
  if (!user) {
    return reply.status(401).send({ error: "Invalid email or password" });
  }

  const passwordMatches = await bcrypt.compare(password, user.passwordHash);
  if (!passwordMatches) {
    return reply.status(401).send({ error: "Invalid email or password" });
  }

  const token = signToken({ sub: user.id, email: user.email });

  return reply.status(200).send({ token });
});

// --- Get current user (protected) ---------------------------------------
app.get("/users/me", async (request, reply) => {
  const authHeader = request.headers.authorization;

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return reply.status(401).send({ error: "Missing or invalid Authorization header" });
  }

  try {
    const payload = verifyToken(authHeader.slice("Bearer ".length));
    const user = await prisma.user.findUnique({ where: { id: payload.sub } });

    if (!user) {
      return reply.status(404).send({ error: "User not found" });
    }

    return reply.status(200).send({
      id: user.id,
      name: user.name,
      email: user.email,
      createdAt: user.createdAt,
    });
  } catch {
    return reply.status(401).send({ error: "Invalid or expired token" });
  }
});

const start = async () => {
  try {
    await initEvents();

    const port = Number(process.env.PORT ?? 3001);
    await app.listen({ port, host: "0.0.0.0" });
  } catch (error) {
    app.log.error(error);
    process.exit(1);
  }
};

const shutdown = async () => {
  app.log.info("shutting down user-service...");
  await closeEvents();
  await prisma.$disconnect();
  await app.close();
  process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

start();
