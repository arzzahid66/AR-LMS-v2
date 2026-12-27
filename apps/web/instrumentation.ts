import type { Instrumentation } from "next";

// Server error reporting (M6): Next calls onRequestError for uncaught server
// errors (pages, route handlers, server actions). We forward a scrubbed event
// to Sentry only when SENTRY_DSN is set (lib/monitoring/*); unset = no-op.
// The request object (headers, body) is deliberately never read.
export function register() {
  // Nothing to initialise: capture is per-error and env-gated.
}

export const onRequestError: Instrumentation.onRequestError = async (error, _request, context) => {
  try {
    const { captureServerError } = await import("@/lib/monitoring/server");
    await captureServerError(error, { route: context.routePath });
  } catch {
    // Monitoring must never mask the original error.
  }
};
