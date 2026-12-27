"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { navActive, navHref } from "@/lib/parent/pwa";
import { cn } from "@/lib/utils";

type Item = { href: string; label: string; shortLabel?: string };

// Inline stroke icons for the parent bottom bar (no icon library). Keyed by section href;
// anything unknown gets the "more" dots.
const ICONS: Record<string, React.ReactNode> = {
  "/parent": (
    <>
      <path d="M3.5 10.5 12 3.5l8.5 7" />
      <path d="M5.5 9.5V20a.5.5 0 0 0 .5.5h12a.5.5 0 0 0 .5-.5V9.5" />
      <path d="M9.5 20.5v-6h5v6" />
    </>
  ),
  "/parent/attendance": (
    <>
      <rect x="3.5" y="5" width="17" height="15.5" rx="2" />
      <path d="M3.5 9.5h17M8 3v4M16 3v4" />
      <path d="m9 15 2 2 4-4" />
    </>
  ),
  "/parent/fees": (
    <>
      <path d="M6 3.5h12V20l-2-1.4L14 20l-2-1.4L10 20l-2-1.4L6 20z" />
      <path d="M9 8h6M9 11.5h6" />
    </>
  ),
  "/parent/diary": (
    <>
      <path d="M12 6.5C10 4.8 7 4.3 4 4.8v13.7c3-.5 6 0 8 1.7 2-1.7 5-2.2 8-1.7V4.8c-3-.5-6 0-8 1.7z" />
      <path d="M12 6.5v13.7" />
    </>
  ),
  "/parent/timetable": (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  "/parent/exams": (
    <>
      <path d="M6 3.5h9L19 7.5V20a.5.5 0 0 1-.5.5h-12A.5.5 0 0 1 6 20z" />
      <path d="M14.5 3.5v4.5H19" />
      <path d="m9 15.5 2 2 4-4.5" />
    </>
  ),
  "/parent/announcements": (
    <>
      <path d="M3.5 11v2.5L7 14.5 9 20h2.2L9.4 14.8 20.5 18V5L7 9.5H3.5z" />
      <path d="M7 9.5v5" />
    </>
  ),
};
const MORE_ICON = (
  <>
    <circle cx="5" cy="12" r="1.7" fill="currentColor" stroke="none" />
    <circle cx="12" cy="12" r="1.7" fill="currentColor" stroke="none" />
    <circle cx="19" cy="12" r="1.7" fill="currentColor" stroke="none" />
  </>
);

function BottomIcon({ href }: { href: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="size-6 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {ICONS[href] ?? MORE_ICON}
    </svg>
  );
}

export function NavLinks({
  items,
  label,
  vertical,
  bottom,
  keepParam,
}: {
  items: Item[];
  label: string;
  vertical?: boolean;
  /** Parent PWA (M5): thumb bar fixed to the bottom on phones instead of the pill row. */
  bottom?: boolean;
  keepParam?: string;
}) {
  const pathname = usePathname();
  const kept = useSearchParams().get(keepParam ?? "");
  const navRef = useRef<HTMLElement>(null);
  // Phone menu row scrolls sideways: keep the current page's pill in view (e.g. "Settings" at the end).
  useEffect(() => {
    if (vertical || bottom) return;
    navRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [pathname, vertical, bottom]);

  if (bottom) {
    return (
      <nav
        ref={navRef}
        aria-label={label}
        data-testid="parent-bottom-nav"
        className="fixed inset-x-0 bottom-0 z-40 border-t bg-background/95 pb-[env(safe-area-inset-bottom)] shadow-[0_-4px_24px_rgba(0,0,0,0.08)] backdrop-blur md:hidden print:hidden"
      >
        <ul className="mx-auto grid max-w-md" style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}>
          {items.map((item) => {
            const active = navActive(item.href, pathname);
            return (
              <li key={item.href} className="min-w-0">
                <Link
                  href={navHref(item.href, keepParam, kept)}
                  aria-label={item.label}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "flex min-h-14 flex-col items-center justify-center gap-0.5 py-1.5 font-medium leading-tight outline-none transition-colors focus-visible:bg-muted",
                    // Six sections (diary included) get 60px each at 360px: smaller labels, none clipped.
                    // Seven (timetable too) get ~51px: no side padding, so "Timetable" fits whole.
                    // Eight (exams too) get 45px: 9px labels keep "Timetable"/"Results" whole.
                    items.length > 7 ? "text-[9px]" : items.length > 5 ? "text-[10px]" : "text-[11px]",
                    items.length > 6 ? "px-0" : "px-0.5",
                    active ? "text-primary" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <span
                    className={cn(
                      "flex items-center justify-center rounded-full py-0.5 transition-colors",
                      // The 52px active pill would overflow a ~51px seven-tab cell (45px at eight).
                      items.length > 7 ? "px-1.5" : items.length > 6 ? "px-2.5" : "px-3.5",
                      active ? "bg-primary text-primary-foreground" : "bg-transparent",
                    )}
                  >
                    <BottomIcon href={item.href} />
                  </span>
                  <span className="max-w-full truncate">{item.shortLabel ?? item.label}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    );
  }

  return (
    <nav ref={navRef} aria-label={label}>
      <ul className={cn("flex gap-1", vertical ? "flex-col" : "overflow-x-auto px-2 py-2")}>
        {items.map((item) => {
          // Sub-pages (e.g. /platform/schools/al-noor) keep their section active; area homes match exactly.
          const active = navActive(item.href, pathname);
          return (
            <li key={item.href} className="shrink-0">
              <Link
                href={navHref(item.href, keepParam, kept)}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex min-h-11 items-center rounded-md px-3 text-sm font-medium",
                  active ? "bg-primary text-primary-foreground" : "hover:bg-muted",
                )}
              >
                {item.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
