import request from "supertest";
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
  await pool.end();
});

const creds = { email: "Ada@Example.com", password: "correct horse" };
const register = (body: object = creds) => request(app).post("/auth/register").send(body);
const cookieOf = (res: request.Response) => String(res.headers["set-cookie"]).split(";")[0]!;

describe("health", () => {
  test("responds ok", async () => {
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
  });
});

describe("register", () => {
  test("creates the user, lowercases the email, starts a session", async () => {
    const res = await register();
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ email: "ada@example.com" });
    const me = await request(app).get("/me").set("Cookie", cookieOf(res));
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ email: "ada@example.com", role: "member" });
  });

  test("never stores the password in plain text", async () => {
    await register();
    const { rows } = await pool.query<{ password_hash: string }>("select password_hash from users");
    expect(rows[0]!.password_hash).not.toContain(creds.password);
    expect(rows[0]!.password_hash.startsWith("scrypt$")).toBe(true);
  });

  test("rejects a duplicate email with 409", async () => {
    await register();
    expect((await register()).status).toBe(409);
  });

  test("rejects a bad email or a short password with 400", async () => {
    expect((await register({ email: "nope", password: "correct horse" })).status).toBe(400);
    expect((await register({ email: "a@b.co", password: "short" })).status).toBe(400);
    expect((await register({})).status).toBe(400);
  });

  test("rejects a body that is not valid JSON with 400", async () => {
    const res = await request(app).post("/auth/register").set("Content-Type", "application/json").send("{nope");
    expect(res.status).toBe(400);
  });
});

describe("login and logout", () => {
  test("logs in with the right password and rejects the wrong one", async () => {
    await register();
    const ok = await request(app).post("/auth/login").send(creds);
    expect(ok.status).toBe(200);
    expect(ok.headers["set-cookie"]).toBeTruthy();
    const bad = await request(app).post("/auth/login").send({ ...creds, password: "wrong password" });
    expect(bad.status).toBe(401);
    const unknown = await request(app).post("/auth/login").send({ email: "who@x.co", password: "whatever1" });
    expect(unknown.status).toBe(401);
  });

  test("logout ends the session", async () => {
    const cookie = cookieOf(await register());
    expect((await request(app).post("/auth/logout").set("Cookie", cookie)).status).toBe(204);
    expect((await request(app).get("/me").set("Cookie", cookie)).status).toBe(401);
  });

  test("/me needs a session", async () => {
    expect((await request(app).get("/me")).status).toBe(401);
    expect((await request(app).get("/me").set("Cookie", "sid=garbage")).status).toBe(401);
  });
});

describe("hardening", () => {
  test("sends no-sniff, no-store and a locked-down CSP on every response", async () => {
    const res = await request(app).get("/health");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(res.headers["strict-transport-security"]).toBeUndefined();
    expect((await request(buildApp(pool, { production: true })).get("/health")).headers["strict-transport-security"]).toContain("max-age=");
  });

  test("answers 429 after too many wrong passwords, and a right one clears the count", async () => {
    const strict = buildApp(pool, { loginFailureLimit: 3 });
    await register();
    const login = (password: string) => request(strict).post("/auth/login").send({ email: creds.email, password });
    expect((await login("wrong password 1")).status).toBe(401);
    expect((await login("correct horse")).status).toBe(200);
    for (let i = 0; i < 3; i++) expect((await login(`wrong password ${i}`)).status).toBe(401);
    expect((await login("correct horse")).status).toBe(429);
  });
});
