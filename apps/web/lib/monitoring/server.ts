import "server-only";
import { captureError, type SentryConfig } from "./capture";

// Server-side Sentry for the Next.js server, off unless SENTRY_DSN is set
// (same env names as the API/worker, runbook §4). SENTRY_DSN is server-only;
// the browser uses NEXT_PUBLIC_SENTRY_DSN separately (app/error.tsx) and only
// if the owner sets it — a DSN is a public ingest key, not a secret, but it
// still stays out of the bundle unless deliberately enabled.
export function serverSentryConfig(
  env: Record<string, string | undefined> = process.env,
): SentryConfig {
  return {
    dsn: env.SENTRY_DSN,
    environment: env.SENTRY_ENVIRONMENT || env.APP_ENV || "production",
    release: env.SENTRY_RELEASE || env.VERCEL_GIT_COMMIT_SHA || undefined,
    service: "web-server",
  };
}

export async function captureServerError(
  error: unknown,
  context: { route?: string } = {},
): Promise<boolean> {
  return captureError(error, serverSentryConfig(), context);
}
