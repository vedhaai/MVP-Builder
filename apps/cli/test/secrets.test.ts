import { expect, test, vi } from "vitest";

// An in-memory stand-in for the OS keychain, so the test never touches the real one.
const vault = new Map<string, string>();
vi.mock("@napi-rs/keyring", () => ({
  Entry: class {
    constructor(private readonly service: string, private readonly account: string) {}
    private get key() {
      return `${this.service}/${this.account}`;
    }
    getPassword() {
      return vault.get(this.key) ?? null;
    }
    setPassword(v: string) {
      vault.set(this.key, v);
    }
    deletePassword() {
      return vault.delete(this.key);
    }
  },
}));

const { KeychainTokenStore } = await import("../src/secrets.js");
const { defaultServices } = await import("../src/services.js");

test("keychain store: set, get, delete, and a missing account reads as undefined", async () => {
  const s = new KeychainTokenStore();
  expect(await s.get("github")).toBeUndefined();
  await s.set("github", "tok");
  expect(await s.get("github")).toBe("tok");
  expect(vault.get("mvp-builder/github")).toBe("tok");
  await s.delete("github");
  expect(await s.get("github")).toBeUndefined();
});

test("default services: keychain store, env-overridable client id, GitHub provider", () => {
  const prev = process.env["MVPB_GITHUB_CLIENT_ID"];
  try {
    process.env["MVPB_GITHUB_CLIENT_ID"] = "custom-id";
    const svc = defaultServices();
    expect(svc.clientId).toBe("custom-id");
    expect(svc.store).toBeInstanceOf(KeychainTokenStore);
    expect(typeof svc.providerFor("t")).toBe("object");
    delete process.env["MVPB_GITHUB_CLIENT_ID"];
    expect(defaultServices().clientId).not.toBe("custom-id");
  } finally {
    if (prev === undefined) delete process.env["MVPB_GITHUB_CLIENT_ID"];
    else process.env["MVPB_GITHUB_CLIENT_ID"] = prev;
  }
});
