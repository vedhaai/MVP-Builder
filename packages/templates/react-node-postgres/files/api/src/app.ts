import express, { type ErrorRequestHandler, type Request, type Response } from "express";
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
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json());
  const secure = options.production ? "; Secure" : "";

  const setSession = (res: Response, token: string, maxAge: number) =>
    res.setHeader("Set-Cookie", `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`);

  async function startSession(res: Response, userId: string) {
    const token = newToken();
    await pool.query(
      "insert into sessions (token_hash, user_id, expires_at) values ($1, $2, now() + make_interval(days => $3))",
      [hashToken(token), userId, SESSION_DAYS],
    );
    setSession(res, token, SESSION_DAYS * 24 * 3600);
  }

  async function currentUser(req: Request) {
    const token = cookieValue(req.headers.cookie, COOKIE);
    if (!token) return undefined;
    const result = await pool.query<{ id: string; email: string; role: string }>(
      `select u.id, u.email, u.role from sessions s join users u on u.id = s.user_id
       where s.token_hash = $1 and s.expires_at > now()`,
      [hashToken(token)],
    );
    return result.rows[0];
  }

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  app.post("/auth/register", async (req, res) => {
    const creds = readCredentials(req.body);
    if (!creds) {
      res.status(400).json({ error: "Enter a valid email and a password of at least 8 characters." });
      return;
    }
    try {
      const result = await pool.query<{ id: string }>(
        "insert into users (email, password_hash) values ($1, $2) returning id",
        [creds.email, await hashPassword(creds.password)],
      );
      const id = result.rows[0]!.id;
      await startSession(res, id);
      res.status(201).json({ id, email: creds.email });
    } catch (err) {
      if ((err as { code?: string }).code === "23505") {
        res.status(409).json({ error: "An account with that email already exists." });
        return;
      }
      throw err;
    }
  });

  app.post("/auth/login", async (req, res) => {
    const creds = readCredentials(req.body);
    const fail = () => res.status(401).json({ error: "Wrong email or password." });
    if (!creds) return fail();
    const result = await pool.query<{ id: string; password_hash: string }>(
      "select id, password_hash from users where email = $1",
      [creds.email],
    );
    const user = result.rows[0];
    if (!user || !(await verifyPassword(creds.password, user.password_hash))) return fail();
    await startSession(res, user.id);
    res.json({ id: user.id, email: creds.email });
  });

  app.post("/auth/logout", async (req, res) => {
    const token = cookieValue(req.headers.cookie, COOKIE);
    if (token) await pool.query("delete from sessions where token_hash = $1", [hashToken(token)]);
    setSession(res, "", 0);
    res.status(204).end();
  });

  app.get("/me", async (req, res) => {
    const user = await currentUser(req);
    if (!user) {
      res.status(401).json({ error: "Not signed in." });
      return;
    }
    res.json(user);
  });

  // A body that is not valid JSON is the caller's mistake (400); anything else is ours (500).
  // Express recognises an error handler by its four parameters, so the unused one must stay.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const onError: ErrorRequestHandler = (err: { type?: string; status?: number }, _req, res, _next) => {
    if (err.type === "entity.parse.failed" || err.status === 400) {
      res.status(400).json({ error: "The request body is not valid JSON." });
      return;
    }
    console.error(err);
    res.status(500).json({ error: "Something went wrong." });
  };
  app.use(onError);

  return app;
}
