// Login-page install banner decisions (all roles, before sign-in). Reuses the
// parent install card's rules (lib/parent/pwa.ts) and its 30-day dismissal, so
// dismissing in one place dismisses in the other; adds the mobile-only gate.
import { installCardKind } from "@/lib/parent/pwa";

/** A phone (or iPad): mobile user agent, or a narrow touch screen. Desktops never
 *  get the banner, even when Chromium offers an install prompt there. */
export function isMobileDevice(nav: { userAgent: string; maxTouchPoints: number }, narrowScreen: boolean): boolean {
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(nav.userAgent)) return true;
  return narrowScreen && nav.maxTouchPoints > 0;
}

export function installBannerKind(input: {
  standalone: boolean;
  dismissed: boolean;
  hasPrompt: boolean;
  iosNeedsHomeScreen: boolean;
  mobile: boolean;
}): "prompt" | "ios" | null {
  if (!input.mobile) return null;
  return installCardKind(input);
}
