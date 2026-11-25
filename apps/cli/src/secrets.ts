import { Entry } from "@napi-rs/keyring";
import type { TokenStore } from "@mvpb/providers-core";

const SERVICE = "mvp-builder";

/** OS keychain (Windows Credential Manager, macOS Keychain, Secret Service). CLI use only. */
export class KeychainTokenStore implements TokenStore {
  async get(account: string): Promise<string | undefined> {
    return new Entry(SERVICE, account).getPassword() ?? undefined;
  }
  async set(account: string, token: string): Promise<void> {
    new Entry(SERVICE, account).setPassword(token);
  }
  async delete(account: string): Promise<void> {
    new Entry(SERVICE, account).deletePassword();
  }
}
