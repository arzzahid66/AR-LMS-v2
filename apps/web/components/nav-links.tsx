"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { navActive, navHref } from "@/lib/parent/pwa";
import { cn } from "@/lib/utils";

type Item = { href: string; label: string; shortLabel?: string; badge?: number };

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
  "/parent/certificates": (
    <>
      <circle cx="12" cy="9" r="5.5" />
      <path d="m8.8 13.5-1.8 7 5-2.8 5 2.8-1.8-7" />
    </>
  ),
  "/parent/chat": (
    <>
      <path d="M4 5.5h16v11H9l-5 4z" />
      <path d="M8 9.5h8M8 12.5h5" />
    </>
  ),
  "/parent/namaz": (
    <>
      <path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z" />
    </>
  ),
  "/parent/syllabus": (
    <>
      <rect x="5" y="3.5" width="14" height="17" rx="2" />
      <path d="m8.5 9 1.2 1.2L12 7.8M14 9h2M8.5 14l1.2 1.2L12 12.8M14 14h2" />
    </>
  ),
  "/parent/tutor": (
    <>
      <path d="M12 6.5C10 4.8 7 4.3 4 4.8v13.7c3-.5 6 0 8 1.7 2-1.7 5-2.2 8-1.7V4.8c-3-.5-6 0-8 1.7z" />
      <path d="M12 6.5v13.7" />
      <path d="m17.5 2.5.6 1.7 1.7.6-1.7.6-.6 1.7-.6-1.7-1.7-.6 1.7-.6z" />
    </>
  ),
  "/parent/lessons": (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2.5" />
      <path d="m10.5 9.5 5 2.5-5 2.5z" />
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
  // Same for a crowded bottom bar (8+ tabs scroll, below); ≤7 tabs fit whole, nothing to scroll.
  useEffect(() => {
    if (vertical || (bottom && items.length <= 7)) return;
    navRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [pathname, vertical, bottom, items.length]);

  if (bottom) {
    // The floating pill's inner width at 360px is 322px (336 pill - border - px-1.5):
    // five tabs get 64.4px, six 53.7px, seven 46px — all over the 44px touch floor.
    // Eight would get 40.3px, under the floor with labels clipped, so 8+ tabs scroll
    // sideways instead, each ≥68px so "Certificates" stays whole; the active tab is
    // scrolled into view, and Messages is ordered early so its badge shows unscrolled.
    // (The real parent bar caps at five via parentBottomMenu; this keeps the
    // component honest for any wider set it is handed.)
    const crowded = items.length > 7;
    return (
      <nav
        ref={navRef}
        aria-label={label}
        data-testid="parent-bottom-nav"
        className="glass-float fixed inset-x-3 bottom-[calc(0.75rem+env(safe-area-inset-bottom))] z-40 mx-auto max-w-md overflow-hidden rounded-[1.75rem] border px-1.5 py-1 md:hidden print:hidden"
      >
        <ul
          className={cn("mx-auto max-w-md", crowded ? "flex overflow-x-auto" : "grid")}
          style={crowded ? undefined : { gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}
        >
          {items.map((item) => {
            const active = navActive(item.href, pathname);
            return (
              <li key={item.href} className={crowded ? "min-w-[4.25rem] flex-1" : "min-w-0"}>
                <Link
                  href={navHref(item.href, keepParam, kept)}
                  aria-label={item.label}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "flex min-h-14 flex-col items-center justify-center gap-0.5 py-1.5 font-medium leading-tight outline-none transition-colors focus-visible:bg-muted",
                    // Six sections get 53.7px each at 360px: 10px labels, no side
                    // padding, so "Timetable" fits whole. Seven get 46px: 9px
                    // labels keep "Timetable"/"Results" whole. Crowded (8+,
                    // scrolling, ≥68px each) goes back to 10px whole labels.
                    crowded ? "text-[10px]" : items.length > 6 ? "text-[9px]" : items.length > 5 ? "text-[10px]" : "text-[11px]",
                    !crowded && items.length > 5 ? "px-0" : "px-0.5",
                    active ? "text-primary" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <span
                    className={cn(
                      "relative flex items-center justify-center rounded-full py-0.5 transition-colors",
                      // The 52px active pill fits a 53.7px six-tab cell but would
                      // overflow a 46px seven-tab cell, so seven steps down to 44px.
                      crowded ? "px-3.5" : items.length > 6 ? "px-2.5" : "px-3.5",
                      active ? "bg-primary bg-[image:var(--primary-gradient)] text-primary-foreground shadow-[0_6px_14px_-6px_var(--primary)]" : "bg-transparent",
                    )}
                  >
                    <BottomIcon href={item.href} />
                    {item.badge ? (
                      <span
                        data-testid="nav-unread-badge"
                        className="absolute -end-1 -top-1 flex min-h-5 min-w-5 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-bold text-danger-foreground ring-2 ring-background"
                      >
                        {item.badge > 99 ? "99+" : item.badge}
                      </span>
                    ) : null}
                  </span>
                  <span
                    className={cn(
                      "max-w-full truncate",
                      !crowded && (item.shortLabel ?? item.label).length >= 12 && "text-[9px] tracking-[-0.01em]",
                    )}
                  >
                    {item.shortLabel ?? item.label}
                  </span>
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
                {item.badge ? (
                  <span
                    data-testid="nav-unread-badge"
                    className="ms-2 flex min-h-5 min-w-5 items-center justify-center rounded-full bg-danger px-1 text-[11px] font-bold text-danger-foreground"
                  >
                    {item.badge > 99 ? "99+" : item.badge}
                  </span>
                ) : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
