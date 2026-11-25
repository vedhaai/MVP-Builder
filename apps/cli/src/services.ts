import {
  DEFAULT_CLIENT_ID,
  GitHubProvider,
  pollForToken,
  requestDeviceCode,
  type DeviceCode,
  type FetchLike,
} from "@mvpb/provider-github";
import type { Provider, TokenStore } from "@mvpb/providers-core";
import type { CommandRunner } from "@mvpb/verify";
import type { GitRunner } from "./push.js";
import { KeychainTokenStore } from "./secrets.js";

/** Everything the CLI touches outside the filesystem. Tests replace all of it with fakes. */
export interface Services {
  store: TokenStore;
  clientId: string;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  git?: GitRunner;
  /** Azure Resource Manager for the preview deploy. Defaults to the real thing, signed in by device code. */
  arm?: import("./azure.js").Arm;
  /** Runs mvpb.json commands. Defaults to a real shell. */
  runCommand?: CommandRunner;
  /** Build a provider from a token. */
  providerFor: (token: string) => Provider;
  requestDeviceCode: typeof requestDeviceCode;
  pollForToken: typeof pollForToken;
}

export function defaultServices(): Services {
  return {
    store: new KeychainTokenStore(),
    clientId: process.env["MVPB_GITHUB_CLIENT_ID"] ?? DEFAULT_CLIENT_ID,
    providerFor: (token) => new GitHubProvider({ token }),
    requestDeviceCode,
    pollForToken,
  };
}

export type { DeviceCode };
