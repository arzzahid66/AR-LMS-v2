import { describe, expect, it } from "vitest";
import { installBannerKind, isMobileDevice } from "@/lib/pwa-install";

const android = { userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari/537.36", maxTouchPoints: 5 };
const iphone = { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1", maxTouchPoints: 5 };
const desktop = { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0", maxTouchPoints: 0 };

describe("mobile gate", () => {
  it("phones and iPads count, desktops do not", () => {
    expect(isMobileDevice(android, true)).toBe(true);
    expect(isMobileDevice(iphone, true)).toBe(true);
    expect(isMobileDevice(desktop, false)).toBe(false);
    expect(isMobileDevice(desktop, true)).toBe(false); // narrow window, no touch: still a desktop
    expect(isMobileDevice({ ...desktop, maxTouchPoints: 10 }, true)).toBe(true); // small touch laptop/tablet
  });
});

describe("install banner decisions", () => {
  const base = { standalone: false, dismissed: false, hasPrompt: true, iosNeedsHomeScreen: false, mobile: true };
  it("Android with a prompt gets the install button", () => {
    expect(installBannerKind(base)).toBe("prompt");
  });
  it("iPhone Safari gets the home-screen steps", () => {
    expect(installBannerKind({ ...base, hasPrompt: false, iosNeedsHomeScreen: true })).toBe("ios");
  });
  it("never on desktop, installed, or dismissed", () => {
    expect(installBannerKind({ ...base, mobile: false })).toBeNull();
    expect(installBannerKind({ ...base, standalone: true })).toBeNull();
    expect(installBannerKind({ ...base, dismissed: true })).toBeNull();
    expect(installBannerKind({ ...base, hasPrompt: false })).toBeNull();
  });
});
