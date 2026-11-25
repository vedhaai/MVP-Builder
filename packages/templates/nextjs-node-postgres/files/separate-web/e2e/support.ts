import type { Page, Route } from "@playwright/test";

/**
 * A stand-in for the API that follows the contract (register, login, logout, me).
 * Keep it in step with the OpenAPI file in the spec repo.
 */
export async function installApi(page: Page): Promise<void> {
  const users = new Map<string, string>();
  let signedInAs: string | undefined;

  const reply = (route: Route, status: number, body?: unknown) =>
    route.fulfill({
      status,
      contentType: "application/json",
      body: body === undefined ? "" : JSON.stringify(body),
    });

  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^\/api/, "");
    const body = (request.postDataJSON() ?? {}) as { email?: string; password?: string };
    const email = body.email?.trim().toLowerCase() ?? "";

    if (path === "/auth/register" && request.method() === "POST") {
      if (users.has(email)) return reply(route, 409, { error: "An account with that email already exists." });
      users.set(email, body.password ?? "");
      signedInAs = email;
      return reply(route, 201, { id: "u-1", email });
    }
    if (path === "/auth/login" && request.method() === "POST") {
      if (!users.has(email) || users.get(email) !== body.password) {
        return reply(route, 401, { error: "Wrong email or password." });
      }
      signedInAs = email;
      return reply(route, 200, { id: "u-1", email });
    }
    if (path === "/auth/logout" && request.method() === "POST") {
      signedInAs = undefined;
      return reply(route, 204);
    }
    if (path === "/me") {
      return signedInAs
        ? reply(route, 200, { id: "u-1", email: signedInAs, role: "member" })
        : reply(route, 401, { error: "Not signed in." });
    }
    return reply(route, 404, { error: "Not found" });
  });
}
