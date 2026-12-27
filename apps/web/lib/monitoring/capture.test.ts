import { describe, expect, it, vi } from "vitest";
import { buildEvent, captureError, parseDsn } from "./capture";
import { scrubText, scrubUrl, scrubValue } from "./scrub";

const DSN = "https://abc123@o1.ingest.sentry.io/42";

describe("scrub", () => {
  it("redacts emails, CNIC, mobile, JWT, DSN, DB url and long hex", () => {
    const out = scrubText(
      "a@b.pk 35202-1234567-1 03001234567 eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig " +
        "postgres://u:p@host/db https://key@o1.ingest.sentry.io/42 " + "a".repeat(40),
    );
    expect(out).not.toContain("a@b.pk");
    expect(out).not.toContain("35202");
    expect(out).not.toContain("03001234567");
    expect(out).not.toContain("eyJ");
    expect(out).not.toContain("postgres://");
    expect(out).not.toContain("ingest.sentry.io");
    expect(out).not.toContain("a".repeat(40));
  });

  it("redacts the SEND BACK shapes: undashed CNIC, spaced +92, opaque token, argon2, base32 TOTP, dashed UUID", () => {
    const opaque = "Ab3_-xY9".repeat(6);
    const argon = "$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHQ$RdescudvJCsgt3ub+b+dWRWJTmaaJObG";
    const totp = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
    const uuid = "550e8400-e29b-41d4-a716-446655440000";
    const out = scrubText(
      `cnic 3520212345671 phone +92 300 1234567 alt 0300-1234567 alt2 0300 1234567 ` +
        `token ${opaque} hash ${argon} totp ${totp} grouped JBSW Y3DP EHPK 3PXP id ${uuid} ` +
        `uri otpauth://totp/x?secret=${totp} enc enc:v1:abcDEF123_-xyz`,
    );
    for (const leaked of [
      "3520212345671",
      "+92 300 1234567",
      "0300-1234567",
      "0300 1234567",
      opaque,
      "argon2id",
      totp,
      "JBSW Y3DP",
      uuid,
      "otpauth://",
      "enc:v1:",
    ]) {
      expect(out).not.toContain(leaked);
    }
    expect(scrubText("ValueError normal message")).toBe("ValueError normal message");
  });

  it("scrubs pathname and transaction record ids", () => {
    const uuid = "550e8400-e29b-41d4-a716-446655440000";
    expect(scrubUrl(`/admin/students/${uuid}`)).toBe("/admin/students/[redacted]");
    const event = buildEvent(
      new Error("boom"),
      { dsn: DSN, service: "web-client" },
      { route: `/admin/fees/challans/${uuid}/print`, url: `/admin/students/${uuid}` },
    );
    const text = JSON.stringify(event);
    expect(text).not.toContain(uuid);
    expect(event.transaction).toBe("/admin/fees/challans/[redacted]/print");
    expect((event.request as { url: string }).url).toBe("/admin/students/[redacted]");
  });

  it("redacts sensitive keys at any depth and drops url query", () => {
    expect(scrubValue({ user: { password: "x", email: "a@b.pk" }, ok: 1 })).toEqual({
      user: { password: "[redacted]", email: "[redacted]" },
      ok: 1,
    });
    expect(scrubUrl("https://school.example.pk/reset?token=abc#x")).toBe(
      "https://school.example.pk/reset",
    );
  });
});

describe("sentry capture (env-gated)", () => {
  it("parses a DSN and rejects junk/unset", () => {
    expect(parseDsn(DSN)).toEqual({
      storeUrl: "https://o1.ingest.sentry.io/api/42/store/",
      publicKey: "abc123",
    });
    expect(parseDsn(undefined)).toBeNull();
    expect(parseDsn("")).toBeNull();
    expect(parseDsn("not a url")).toBeNull();
    expect(parseDsn("https://o1.ingest.sentry.io/42")).toBeNull(); // no key
  });

  it("requires https for the DSN, except a localhost dev Sentry", () => {
    expect(parseDsn("http://abc123@o1.ingest.sentry.io/42")).toBeNull(); // clear text
    expect(parseDsn("ftp://abc123@o1.ingest.sentry.io/42")).toBeNull();
    expect(parseDsn("http://abc123@localhost:9000/42")).toEqual({
      storeUrl: "http://localhost:9000/api/42/store/",
      publicKey: "abc123",
    });
    expect(parseDsn("http://abc123@127.0.0.1:9000/42")?.storeUrl).toBe(
      "http://127.0.0.1:9000/api/42/store/",
    );
  });

  it("builds an event with no user/headers/body and a scrubbed message", () => {
    const event = buildEvent(new Error("login failed for a@b.pk"), {
      dsn: DSN,
      environment: "production",
      release: "sha123",
      service: "web-server",
    }, { route: "/admin/fees" });
    const text = JSON.stringify(event);
    expect(text).not.toContain("a@b.pk");
    expect(event).not.toHaveProperty("user");
    expect(event).not.toHaveProperty("breadcrumbs");
    expect((event.request as { url: string }).url).not.toContain("?");
    expect(event.release).toBe("sha123");
    expect(event.tags).toEqual({ service: "web-server" });
  });

  it("is a no-op without a DSN and posts scrubbed JSON with one", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 }));
    await expect(
      captureError(new Error("x"), { service: "web-server" }, {}, fetchImpl as never),
    ).resolves.toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();

    await expect(
      captureError(new Error("boom a@b.pk"), { dsn: DSN, service: "web-client" }, {}, fetchImpl as never),
    ).resolves.toBe(true);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://o1.ingest.sentry.io/api/42/store/");
    expect(String(init.body)).not.toContain("a@b.pk");
    expect((init.headers as Record<string, string>)["X-Sentry-Auth"]).toContain("sentry_key=abc123");
  });

  it("swallows network failure", async () => {
    const fetchImpl = vi.fn(async () => { throw new Error("down"); });
    await expect(
      captureError(new Error("x"), { dsn: DSN, service: "web-server" }, {}, fetchImpl as never),
    ).resolves.toBe(false);
  });
});
