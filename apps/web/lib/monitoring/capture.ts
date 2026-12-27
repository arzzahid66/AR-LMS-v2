import { scrubText, scrubUrl } from "./scrub";

// Minimal Sentry capture without @sentry/nextjs (M6): that package pulls a large
// dependency tree, build-time source-map upload and a tunnel route; all we need
// is "an error happened, scrubbed" — the same posture as the API/worker. So we
// POST one event to the DSN's store endpoint directly. Env-gated: no DSN, no
// network, no behaviour change. No bodies/headers/cookies/user/PII are sent:
// only the error type, the scrubbed message, scrubbed stack frame locations,
// the route pattern / path (no query), release and environment.

export type SentryConfig = {
  dsn?: string;
  environment?: string;
  release?: string;
  service: "web-server" | "web-client";
};

type ParsedDsn = { storeUrl: string; publicKey: string };

export function parseDsn(dsn: string | undefined): ParsedDsn | null {
  if (!dsn?.trim()) return null;
  try {
    const url = new URL(dsn.trim());
    // https only: a plain-http DSN would post error events (and the ingest
    // key) in clear text. http is allowed solely for a localhost dev Sentry.
    const local = ["localhost", "127.0.0.1", "[::1]", "::1"].includes(url.hostname);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return null;
    const projectId = url.pathname.replace(/\//g, "");
    if (!url.username || !/^\d+$/.test(projectId)) return null;
    const basePath = url.pathname.slice(0, url.pathname.lastIndexOf("/"));
    return {
      storeUrl: `${url.protocol}//${url.host}${basePath}/api/${projectId}/store/`,
      publicKey: url.username,
    };
  } catch {
    return null;
  }
}

type Frame = { filename: string; function?: string; lineno?: number };

/** Stack frames as locations only (no source lines, no locals — locals can hold secrets). */
export function stackFrames(stack: string | undefined): Frame[] {
  if (!stack) return [];
  const frames: Frame[] = [];
  for (const line of stack.split("\n").slice(1, 31)) {
    const m = line.match(/^\s*at\s+(?:(.+?)\s+\()?(.+?):(\d+):\d+\)?\s*$/);
    if (!m) continue;
    frames.push({
      filename: scrubUrl(m[2]),
      ...(m[1] ? { function: scrubText(m[1]) } : {}),
      lineno: Number(m[3]),
    });
  }
  return frames.reverse(); // Sentry wants oldest first
}

export function buildEvent(
  error: unknown,
  config: SentryConfig,
  context: { route?: string; url?: string } = {},
): Record<string, unknown> {
  const err = error instanceof Error ? error : new Error(String(error));
  const frames = stackFrames(err.stack);
  return {
    event_id: globalThis.crypto.randomUUID().replace(/-/g, ""),
    timestamp: new Date().toISOString(),
    platform: "javascript",
    level: "error",
    environment: config.environment || "production",
    ...(config.release ? { release: scrubText(config.release) } : {}),
    tags: { service: config.service },
    exception: {
      values: [
        {
          type: scrubText(err.name || "Error"),
          value: scrubText(err.message || ""),
          ...(frames.length ? { stacktrace: { frames } } : {}),
        },
      ],
    },
    ...(context.route || context.url
      ? { request: { url: scrubUrl(context.url ?? context.route ?? "") } }
      : {}),
    ...(context.route ? { transaction: scrubText(context.route) } : {}),
  };
}

/** Fire-and-forget: monitoring must never break or slow the request that failed. */
export async function captureError(
  error: unknown,
  config: SentryConfig,
  context: { route?: string; url?: string } = {},
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const parsed = parseDsn(config.dsn);
  if (!parsed) return false;
  try {
    const res = await fetchImpl(parsed.storeUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${parsed.publicKey}, sentry_client=fss-web/1.0`,
      },
      body: JSON.stringify(buildEvent(error, config, context)),
      signal: AbortSignal.timeout(3000),
      keepalive: true,
    });
    return res.ok;
  } catch {
    return false;
  }
}
