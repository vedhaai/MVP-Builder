import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import type pg from "pg";
import { hashPassword, hashToken, newToken, verifyPassword } from "./auth.js";

const COOKIE = "sid";
const SESSION_DAYS = 7;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface AppOptions {
  production?: boolean;
}

interface Credentials {
  email: string;
  password: string;
}

function readCredentials(body: unknown): Credentials | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const { email, password } = body as Record<string, unknown>;
  if (typeof email !== "string" || typeof password !== "string") return undefined;
  const e = email.trim().toLowerCase();
  if (!EMAIL_RE.test(e) || password.length < 8 || password.length > 200) return undefined;
  return { email: e, password };
}

function cookieValue(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return undefined;
}

export function buildApp(pool: pg.Pool, options: AppOptions = {}) {
  const app = Fastify({ logger: false });
  const secure = options.production ? "; Secure" : "";

  const setSession = (reply: FastifyReply, token: string, maxAge: number) =>
    reply.header("set-cookie", `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`);

  async function startSession(reply: FastifyReply, userId: string) {
    const token = newToken();
    await pool.query(
      "insert into sessions (token_hash, user_id, expires_at) values ($1, $2, now() + make_interval(days => $3))",
      [hashToken(token), userId, SESSION_DAYS],
    );
    setSession(reply, token, SESSION_DAYS * 24 * 3600);
  }

  async function currentUser(req: FastifyRequest) {
    const token = cookieValue(req.headers.cookie, COOKIE);
    if (!token) return undefined;
    const res = await pool.query<{ id: string; email: string; role: string }>(
      `select u.id, u.email, u.role from sessions s join users u on u.id = s.user_id
       where s.token_hash = $1 and s.expires_at > now()`,
      [hashToken(token)],
    );
    return res.rows[0];
  }

  app.get("/health", async () => ({ status: "ok" }));

  app.post("/auth/register", async (req, reply) => {
    const creds = readCredentials(req.body);
    if (!creds) return reply.code(400).send({ error: "Enter a valid email and a password of at least 8 characters." });
    try {
      const res = await pool.query<{ id: string }>(
        "insert into users (email, password_hash) values ($1, $2) returning id",
        [creds.email, await hashPassword(creds.password)],
      );
      const id = res.rows[0]!.id;
      await startSession(reply, id);
      return reply.code(201).send({ id, email: creds.email });
    } catch (err) {
      if ((err as { code?: string }).code === "23505") {
        return reply.code(409).send({ error: "An account with that email already exists." });
      }
      throw err;
    }
  });

  app.post("/auth/login", async (req, reply) => {
    const creds = readCredentials(req.body);
    const fail = () => reply.code(401).send({ error: "Wrong email or password." });
    if (!creds) return fail();
    const res = await pool.query<{ id: string; password_hash: string }>(
      "select id, password_hash from users where email = $1",
      [creds.email],
    );
    const user = res.rows[0];
    if (!user || !(await verifyPassword(creds.password, user.password_hash))) return fail();
    await startSession(reply, user.id);
    return { id: user.id, email: creds.email };
  });

  app.post("/auth/logout", async (req, reply) => {
    const token = cookieValue(req.headers.cookie, COOKIE);
    if (token) await pool.query("delete from sessions where token_hash = $1", [hashToken(token)]);
    setSession(reply, "", 0);
    return reply.code(204).send();
  });

  app.get("/me", async (req, reply) => {
    const user = await currentUser(req);
    if (!user) return reply.code(401).send({ error: "Not signed in." });
    return user;
  });

  return app;
}
