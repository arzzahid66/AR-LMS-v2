import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PasswordInput, SecretValue } from "./password-input";

describe("PasswordInput", () => {
  it("is hidden by default with an accessible 44px eye toggle", () => {
    const html = renderToString(
      createElement(PasswordInput, { name: "password", autoComplete: "current-password", id: "auth-password" }),
    );
    expect(html).toContain('type="password"');
    expect(html).toContain('name="password"');
    expect(html).toContain('autoComplete="current-password"');
    expect(html).toContain('aria-label="Show password"');
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain("size-11"); // 44px touch target
    expect(html).toContain('data-testid="password-eye"');
  });

  it("preserves new-password autocomplete for change/reset fields", () => {
    const html = renderToString(createElement(PasswordInput, { name: "new_password", autoComplete: "new-password" }));
    expect(html).toContain('autoComplete="new-password"');
    expect(html).toContain('type="password"');
  });
});

describe("SecretValue", () => {
  it("shows a one-time temporary password with a hide eye", () => {
    const html = renderToString(createElement(SecretValue, { value: "Temp-Pass-123" }));
    expect(html).toContain("Temp-Pass-123");
    expect(html).toContain('data-testid="temp-password"');
    expect(html).toContain('aria-label="Hide password"');
    expect(html).toContain('aria-pressed="true"');
  });
});
