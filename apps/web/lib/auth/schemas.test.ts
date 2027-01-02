import { describe, expect, it } from "vitest";
import { getT } from "@/lib/i18n";
import { apiErrorKey, changePasswordSchema, fieldErrors, forgotSchema, loginSchema, resetPasswordOtpSchema, resetPasswordSchema } from "./schemas";

const t = getT();
const errorsOf = (r: { success: boolean; error?: Parameters<typeof fieldErrors>[0] }) => (r.success || !r.error ? {} : fieldErrors(r.error));

describe("auth schemas match the API password rules", () => {
  it("login needs both fields; the username is trimmed, the password is not", () => {
    expect(errorsOf(loginSchema(t).safeParse({ username: " ", password: "" }))).toEqual({
      username: t("auth.err.usernameRequired"),
      password: t("auth.err.passwordRequired"),
    });
    const ok = loginSchema(t).safeParse({ username: " admin ", password: " pass " });
    expect(ok.success && ok.data).toEqual({ username: "admin", password: " pass " });
  });

  it("login identifier: username, email or phone all pass, nothing is format-blocked", () => {
    // The API resolves which of the three it is; the form must not stop any.
    for (const username of ["ahmed.khan", "ahmed@example.com", "03001234567", "+92 300 1234567", "00923001234567"]) {
      const r = loginSchema(t).safeParse({ username: ` ${username} `, password: "x" });
      expect(r.success && r.data.username, username).toBe(username);
    }
    // A long email (over the old 64-char username cap) passes up to 254.
    const email = `${"a".repeat(242)}@example.com`; // 254 characters
    expect(loginSchema(t).safeParse({ username: email, password: "x" }).success).toBe(true);
    expect(errorsOf(loginSchema(t).safeParse({ username: `${email}x`, password: "x" })).username).toBe(
      t("auth.err.usernameRequired"),
    );
  });

  const change = (new_password: string, extra: Partial<Record<string, string>> = {}) =>
    errorsOf(changePasswordSchema(t, "Teacher").safeParse({ current_password: "old-pass-123", new_password, confirm_password: new_password, ...extra }));

  it("new password: 10 to 128 characters (counted like the API)", () => {
    expect(change("short-pw1").new_password).toBe(t("auth.err.passwordMin", { min: "10" }));
    expect(change("a1b2c3d4e5")).toEqual({});
    expect(change("abcd".repeat(32) + "e").new_password).toBe(t("auth.err.passwordMax", { max: "128" }));
    expect(change("abcd".repeat(32))).toEqual({});
    expect(change("😀😀😀😀😀ab").new_password).toBeDefined(); // 7 characters, 12 UTF-16 units
  });

  it("new password: fewer than 4 different characters is too common; no username (any case)", () => {
    expect(change("aaaaabbbbb").new_password).toBe(t("auth.err.passwordCommon"));
    expect(change("my-TEACHER-pass").new_password).toBe(t("auth.err.passwordUsername"));
  });

  it("confirm must match and the new password must differ from the current one", () => {
    expect(change("good-pass-2027", { confirm_password: "other" }).confirm_password).toBe(t("auth.err.confirm"));
    expect(change("old-pass-123").new_password).toBe(t("auth.err.samePassword"));
  });

  it("reset needs the token from the link", () => {
    const r = resetPasswordSchema(t).safeParse({ token: "", new_password: "good-pass-2027", confirm_password: "good-pass-2027" });
    expect(errorsOf(r).token).toBe(t("auth.err.linkInvalid"));
  });

  it("forgot accepts a username or an email (up to 254), nothing empty", () => {
    expect(errorsOf(forgotSchema(t).safeParse({ username: " " })).username).toBe(t("auth.err.identifierRequired"));
    const email = `${"a".repeat(242)}@example.com`; // 254 characters
    const ok = forgotSchema(t).safeParse({ username: ` ${email} ` });
    expect(ok.success && ok.data.username).toBe(email);
    expect(errorsOf(forgotSchema(t).safeParse({ username: `${email}x` })).username).toBe(t("auth.err.identifierRequired"));
  });

  it("code step: 6 digits (spaces/hyphens pasted in are dropped), password rules and confirm", () => {
    const base = { username: "teacher@example.com", new_password: "good-pass-2027", confirm_password: "good-pass-2027" };
    const ok = resetPasswordOtpSchema(t).safeParse({ ...base, code: "123 456" });
    expect(ok.success && ok.data.code).toBe("123456");
    for (const code of ["", "12345", "1234567", "12345a"]) {
      expect(errorsOf(resetPasswordOtpSchema(t).safeParse({ ...base, code })).code, code).toBe(t("auth.err.codeFormat"));
    }
    expect(errorsOf(resetPasswordOtpSchema(t).safeParse({ ...base, code: "123456", confirm_password: "good-pass-2028" })).confirm_password).toBe(t("auth.err.confirm"));
    expect(errorsOf(resetPasswordOtpSchema(t).safeParse({ ...base, code: "123456", new_password: "short", confirm_password: "short" })).new_password).toBe(
      t("auth.err.passwordMin", { min: "10" }),
    );
  });

  it("maps the API's 400 messages; unknown ones stay generic", () => {
    expect(apiErrorKey("password is too common")).toBe("auth.err.passwordCommon");
    expect(apiErrorKey("current password is incorrect")).toBe("auth.err.currentWrong");
    expect(apiErrorKey("invalid or expired reset link")).toBe("auth.err.linkInvalid");
    expect(apiErrorKey("invalid or expired code")).toBe("auth.err.codeInvalid");
    expect(apiErrorKey("something else")).toBeNull();
    expect(apiErrorKey(undefined)).toBeNull();
  });
});
