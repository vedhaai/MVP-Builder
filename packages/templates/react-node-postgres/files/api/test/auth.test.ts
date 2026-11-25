import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { buildApp } from "../src/app.js";
import { createPool } from "../src/db.js";
import { TEST_DATABASE_URL } from "./global-setup.js";

const pool = createPool(TEST_DATABASE_URL);
const app = buildApp(pool);

beforeEach(async () => {
  await pool.query("truncate users cascade");
});
afterAll(async () => {
  await app.close();
  await pool.end();
});

const creds = { email: "Ada@Example.com", password: "correct horse" };
const register = (body: unknown = creds) =>
  app.inject({ method: "POST", url: "/auth/register", payload: body as object });
const cookieOf = (res: { headers: Record<string, unknown> }) => String(res.headers["set-cookie"]).split(";")[0]!;

describe("health", () => {
  test("responds ok", async () => {
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok" });
  });
});

describe("register", () => {
  test("creates the user, lowercases the email, starts a session", async () => {
    const res = await register();
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ email: "ada@example.com" });
    const me = await app.inject({ method: "GET", url: "/me", headers: { cookie: cookieOf(res) } });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({ email: "ada@example.com", role: "member" });
  });

  test("never stores the password in plain text", async () => {
    await register();
    const { rows } = await pool.query<{ password_hash: string }>("select password_hash from users");
    expect(rows[0]!.password_hash).not.toContain(creds.password);
    expect(rows[0]!.password_hash.startsWith("scrypt$")).toBe(true);
  });

  test("rejects a duplicate email with 409", async () => {
    await register();
    expect((await register()).statusCode).toBe(409);
  });

  test("rejects a bad email or a short password with 400", async () => {
    expect((await register({ email: "nope", password: "correct horse" })).statusCode).toBe(400);
    expect((await register({ email: "a@b.co", password: "short" })).statusCode).toBe(400);
    expect((await register({})).statusCode).toBe(400);
  });
});

describe("login and logout", () => {
  test("logs in with the right password and rejects the wrong one", async () => {
    await register();
    const ok = await app.inject({ method: "POST", url: "/auth/login", payload: creds });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers["set-cookie"]).toBeTruthy();
    const bad = await app.inject({ method: "POST", url: "/auth/login", payload: { ...creds, password: "wrong password" } });
    expect(bad.statusCode).toBe(401);
    const unknown = await app.inject({ method: "POST", url: "/auth/login", payload: { email: "who@x.co", password: "whatever1" } });
    expect(unknown.statusCode).toBe(401);
  });

  test("logout ends the session", async () => {
    const cookie = cookieOf(await register());
    expect((await app.inject({ method: "POST", url: "/auth/logout", headers: { cookie } })).statusCode).toBe(204);
    expect((await app.inject({ method: "GET", url: "/me", headers: { cookie } })).statusCode).toBe(401);
  });

  test("/me needs a session", async () => {
    expect((await app.inject({ method: "GET", url: "/me" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/me", headers: { cookie: "sid=garbage" } })).statusCode).toBe(401);
  });
});
