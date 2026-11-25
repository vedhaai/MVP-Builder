export interface ApiResult<T> {
  ok: boolean;
  status: number;
  data?: T;
  error?: string;
}

/** Calls the API through the same-origin /api proxy, so the session cookie is first-party. */
export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<ApiResult<T>> {
  const res = await fetch(`/api${path}`, {
    method: init.method ?? "GET",
    headers: init.body === undefined ? undefined : { "content-type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    credentials: "same-origin",
  });
  const text = await res.text();
  const json = text ? (JSON.parse(text) as Record<string, unknown>) : undefined;
  return {
    ok: res.ok,
    status: res.status,
    ...(res.ok ? { data: json as T } : { error: typeof json?.["error"] === "string" ? json["error"] : "Something went wrong." }),
  };
}
