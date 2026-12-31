import type { ShellMenuItem } from "@/lib/nav";

/**
 * Daily tabs for the phone bar, in the order a parent reaches for them.
 * Diary (today's homework) is a daily check, so it earns a tab; attendance
 * today already shows on Home and its full history waits under More.
 */
const BOTTOM_PRIORITY = ["/parent", "/parent/diary", "/parent/fees", "/parent/chat", "/parent/attendance"];

/**
 * Phone bottom bar: at most five tabs (four daily + More), like every app a
 * parent already uses. Everything else lives on the More page; a sideways-
 * scrolling bar of twelve tabs hides More itself off-screen.
 */
export function parentBottomMenu(menu: readonly ShellMenuItem[]): ShellMenuItem[] {
  const more = menu.find((item) => item.href === "/parent/more");
  const daily = BOTTOM_PRIORITY.flatMap((href) => menu.filter((item) => item.href === href));
  // A school with few sections: fill the bar from the menu, still ending in More.
  for (const item of menu) {
    if (daily.length >= 4) break;
    if (item.href !== "/parent/more" && !daily.includes(item)) daily.push(item);
  }
  return more ? [...daily.slice(0, 4), more] : daily.slice(0, 5);
}

/** Sections the phone bar does not carry: the More page's list. */
export function parentMoreMenu(menu: readonly ShellMenuItem[]): ShellMenuItem[] {
  const inBar = new Set(parentBottomMenu(menu).map((item) => item.href));
  return menu.filter((item) => !inBar.has(item.href));
}
