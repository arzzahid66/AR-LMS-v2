import type { CSSProperties } from "react";
import type { Metadata } from "next";
import { getServerT } from "@/lib/i18n-server";
import { getTenantResult } from "@/lib/tenant";

// The branded offline page (M5): precached by the service worker as
// /offline?school=<slug> and shown when a parent navigation fails with no connection.
// Public branding only — it never reads the session or any child data, and it is styled
// inline so it stays readable even when the JS/CSS chunks are not on the phone.

// Branding comes only from this request's own tenant (host/cookie), exactly like the
// root layout's manifest/theme. The precache URL's ?school=<slug> is a cache key, never
// a tenant selector: another school's brand must not render on this school's origin,
// and the cached head and body can then never disagree about which school this is.
async function schoolFor() {
  const current = await getTenantResult();
  return current.kind === "ok" ? current.school : null;
}

export async function generateMetadata(): Promise<Metadata> {
  const school = await schoolFor();
  return school ? { title: school.tenant.name } : {};
}

export default async function OfflinePage() {
  const t = await getServerT();
  const school = await schoolFor();
  const primary = school?.branding.primary_color ?? "#1E40AF";
  const gradient = school?.branding.gradient_color ?? "#3B82F6";
  const background = "#f7f8fa"; // neutral page; tenant colour stays an accent
  const onPrimary = school?.branding.primary_foreground_color ?? "#ffffff";
  const slug = school?.tenant.slug;

  const page: CSSProperties = {
    minHeight: "100dvh",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: "1.5rem 1rem calc(1.5rem + env(safe-area-inset-bottom))",
    background: `linear-gradient(90deg, ${primary}, ${gradient}) top / 100% 3px no-repeat, ${background}`,
    fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif",
    color: "#171717",
    boxSizing: "border-box",
  };
  const card: CSSProperties = {
    width: "100%",
    maxWidth: "24rem",
    background: "#ffffff",
    border: "1px solid #e5e5e5",
    borderRadius: "1.25rem",
    boxShadow: "0 12px 40px rgba(0,0,0,0.10)",
    padding: "2rem 1.5rem",
    textAlign: "center",
    boxSizing: "border-box",
  };

  return (
    <main style={page}>
      <div style={card}>
        {slug ? (
          // eslint-disable-next-line @next/next/no-img-element -- precached school icon, must work without JS
          <img
            src={`/manifest/${slug}/icon/192`} // the precached icon: a logo_url file is not in the shell cache
            alt=""
            width={72}
            height={72}
            style={{ width: 72, height: 72, borderRadius: "1.1rem", margin: "0 auto", display: "block" }}
          />
        ) : null}
        {school ? (
          <p style={{ margin: "1rem 0 0", fontWeight: 700, fontSize: "1.05rem", overflowWrap: "anywhere" }}>
            <bdi>{school.tenant.name}</bdi>
          </p>
        ) : null}
        <h1 style={{ margin: "0.75rem 0 0", fontSize: "1.5rem", lineHeight: 1.2 }}>{t("pp.offline.title")}</h1>
        <p style={{ margin: "0.75rem 0 0", color: "#525252", lineHeight: 1.55 }}>{t("pp.offline.body")}</p>
        {/* Plain anchor: works with no JS at all (Link needs the router chunks). */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- offline page must work without JS */}
        <a
          href="/parent"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            minHeight: 48,
            marginTop: "1.5rem",
            borderRadius: "0.75rem",
            background: primary,
            color: onPrimary,
            fontWeight: 600,
            textDecoration: "none",
          }}
        >
          {t("pp.offline.retry")}
        </a>
      </div>
    </main>
  );
}
