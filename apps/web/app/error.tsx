"use client";

import { useT } from "@/components/locale-provider";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { captureError } from "@/lib/monitoring/capture";

export default function Error({ error, reset }: { error: Error; reset: () => void }) {
  const t = useT();
  useEffect(() => {
    // Browser Sentry, only if the owner set NEXT_PUBLIC_SENTRY_DSN (M6). The
    // event is scrubbed the same way as the server's: message + stack
    // locations + path only — no query string, form data, cookies or user.
    void captureError(
      error,
      {
        dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
        environment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT || "production",
        release: process.env.NEXT_PUBLIC_SENTRY_RELEASE || undefined,
        service: "web-client",
      },
      { url: window.location.pathname },
    );
  }, [error]);
  return (
    <div role="alert" className="mx-auto max-w-md p-6">
      <h1 className="text-lg font-semibold">{t("app.errorTitle")}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{t("app.errorBody")}</p>
      <Button className="mt-4" onClick={reset}>
        {t("app.retry")}
      </Button>
    </div>
  );
}
