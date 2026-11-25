/** GitHub OAuth App device flow. No client secret is needed. */

export const GITHUB_SCOPES = ["repo", "project", "workflow"];
export const DEFAULT_CLIENT_ID = "Ov23lissrmqiWMNBVCOt";

export interface DeviceCode {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export class DeviceFlowError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "DeviceFlowError";
  }
}

async function postJson(fetchFn: FetchLike, url: string, params: Record<string, string>) {
  const res = await fetchFn(url, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  if (!res.ok && res.status >= 500) throw new DeviceFlowError("unavailable", `GitHub returned ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

export async function requestDeviceCode(
  clientId: string,
  fetchFn: FetchLike = fetch,
  scopes: string[] = GITHUB_SCOPES,
): Promise<DeviceCode> {
  const j = await postJson(fetchFn, "https://github.com/login/device/code", {
    client_id: clientId,
    scope: scopes.join(" "),
  });
  if (typeof j["error"] === "string") throw explain(j["error"] as string);
  return {
    deviceCode: String(j["device_code"]),
    userCode: String(j["user_code"]),
    verificationUri: String(j["verification_uri"]),
    expiresIn: Number(j["expires_in"] ?? 900),
    interval: Number(j["interval"] ?? 5),
  };
}

function explain(code: string): DeviceFlowError {
  const msgs: Record<string, string> = {
    device_flow_disabled: "Device flow is not enabled on the GitHub OAuth App. Tick 'Enable Device Flow' in its settings.",
    access_denied: "Sign-in was cancelled.",
    expired_token: "The sign-in code expired. Run mvpb login github again.",
    token_expired: "The sign-in code expired. Run mvpb login github again.",
    incorrect_client_credentials: "The OAuth App client ID is wrong.",
    incorrect_device_code: "The device code is invalid.",
  };
  return new DeviceFlowError(code, msgs[code] ?? `GitHub sign-in failed: ${code}`);
}

export async function pollForToken(opts: {
  clientId: string;
  device: DeviceCode;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}): Promise<{ token: string; scopes: string[] }> {
  const fetchFn = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  const deadline = now() + opts.device.expiresIn * 1000;
  let interval = opts.device.interval;
  for (;;) {
    await sleep(interval * 1000);
    if (now() > deadline) throw explain("expired_token");
    const j = await postJson(fetchFn, "https://github.com/login/oauth/access_token", {
      client_id: opts.clientId,
      device_code: opts.device.deviceCode,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    });
    if (typeof j["access_token"] === "string") {
      return { token: j["access_token"], scopes: String(j["scope"] ?? "").split(/[ ,]+/).filter(Boolean) };
    }
    const err = String(j["error"] ?? "unknown");
    if (err === "authorization_pending") continue;
    if (err === "slow_down") {
      interval = typeof j["interval"] === "number" ? j["interval"] : interval + 5;
      continue;
    }
    throw explain(err);
  }
}
