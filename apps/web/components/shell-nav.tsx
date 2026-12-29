"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  activeGroupKey,
  bottomNavItems,
  breadcrumbsFor,
  navItemActive,
  searchMenuItems,
  type NavGroupKey,
  type ShellMenuGroup,
  type ShellMenuItem,
} from "@/lib/nav";
import { navHref } from "@/lib/parent/pwa";
import { cn } from "@/lib/utils";

export type ShellStrings = {
  menu: string;
  openMenu: string;
  closeMenu: string;
  collapseSidebar: string;
  expandSidebar: string;
  searchLabel: string;
  searchPlaceholder: string;
  searchNoResults: string;
  notifications: string;
  unread: string; // template with {count}
  breadcrumb: string;
  home: string; // phone bottom bar first tab
  more: string; // phone bottom bar drawer tab
  quickMenu: string; // phone bottom bar landmark (distinct from the main menu)
  help: string; // sidebar footer help heading
  helpHint: string; // sidebar footer help line (school office / platform wording)
  signOut: string; // sidebar footer sign-out label (icon rail tooltip)
};

// Inline stroke icons (no icon library in this app), keyed by group, then by route segment.
const PATHS: Record<string, ReactNode> = {
  overview: (
    <>
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.5" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.5" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.5" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="1.5" />
    </>
  ),
  people: (
    <>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M3 20c.8-3.2 3-5 6-5s5.2 1.8 6 5" />
      <path d="M16 5.2a3.5 3.5 0 0 1 0 5.9M18.5 15.4c1.4.7 2.3 2.2 2.7 4.6" />
    </>
  ),
  attendance: (
    <>
      <rect x="3.5" y="5" width="17" height="15.5" rx="2" />
      <path d="M3.5 9.5h17M8 3v4M16 3v4" />
      <path d="m9 15 2 2 4-4" />
    </>
  ),
  fees: (
    <>
      <path d="M6 3.5h12V20l-2-1.4L14 20l-2-1.4L10 20l-2-1.4L6 20z" />
      <path d="M9 8h6M9 11.5h6" />
    </>
  ),
  academics: (
    <>
      <path d="M12 6.5C10 4.8 7 4.3 4 4.8v13.7c3-.5 6 0 8 1.7 2-1.7 5-2.2 8-1.7V4.8c-3-.5-6 0-8 1.7z" />
      <path d="M12 6.5v13.7" />
    </>
  ),
  exams: (
    <>
      <path d="M6 3.5h9L19 7.5V20a.5.5 0 0 1-.5.5h-12A.5.5 0 0 1 6 20z" />
      <path d="M14.5 3.5v4.5H19" />
      <path d="m9 15.5 2 2 4-4.5" />
    </>
  ),
  communication: (
    <>
      <path d="M4 5.5h16v11H9l-5 4z" />
      <path d="M8 9.5h8M8 12.5h5" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3.2" />
      <path d="M12 2.8v3M12 18.2v3M2.8 12h3M18.2 12h3M5.5 5.5l2.1 2.1M16.4 16.4l2.1 2.1M18.5 5.5l-2.1 2.1M7.6 16.4l-2.1 2.1" />
    </>
  ),
  schools: (
    <>
      <path d="M3.5 21h17M5 21V9.5L12 4l7 5.5V21" />
      <path d="M9.5 21v-5h5v5M12 4V2.5" />
    </>
  ),
  plans: (
    <>
      <rect x="3" y="6" width="18" height="13" rx="2" />
      <path d="M3 10h18M7 15h4" />
    </>
  ),
  modules: (
    <>
      <path d="M12 3.5 20 8l-8 4.5L4 8z" />
      <path d="m4 12.5 8 4.5 8-4.5M4 16.5l8 4.5 8-4.5" />
    </>
  ),
  audit: (
    <>
      <path d="M6 3.5h12v17H6z" />
      <path d="M9 8h6M9 12h6M9 16h4" />
    </>
  ),
  students: (
    <>
      <path d="m12 4 10 4.5L12 13 2 8.5z" />
      <path d="M6 10.8V16c0 1.7 2.7 3 6 3s6-1.3 6-3v-5.2M22 8.5V15" />
    </>
  ),
  staff: (
    <>
      <rect x="3.5" y="7" width="17" height="13" rx="2" />
      <path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M3.5 13h17" />
    </>
  ),
  diary: (
    <>
      <path d="M12 6.5C10 4.8 7 4.3 4 4.8v13.7c3-.5 6 0 8 1.7 2-1.7 5-2.2 8-1.7V4.8c-3-.5-6 0-8 1.7z" />
      <path d="M12 6.5v13.7" />
    </>
  ),
  timetable: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  syllabus: (
    <>
      <rect x="5" y="3.5" width="14" height="17" rx="2" />
      <path d="m8.5 9 1.2 1.2L12 7.8M14 9h2M8.5 14l1.2 1.2L12 12.8M14 14h2" />
    </>
  ),
  announcements: (
    <>
      <path d="M3.5 11v2.5L7 14.5 9 20h2.2L9.4 14.8 20.5 18V5L7 9.5H3.5z" />
      <path d="M7 9.5v5" />
    </>
  ),
  chat: (
    <>
      <path d="M4 5.5h16v11H9l-5 4z" />
      <path d="M8 9.5h8M8 12.5h5" />
    </>
  ),
  idcards: (
    <>
      <rect x="2.5" y="5" width="19" height="14" rx="2" />
      <circle cx="8.5" cy="11" r="2" />
      <path d="M5.5 16.5c.6-1.4 1.7-2 3-2s2.4.6 3 2M14.5 9.5h4M14.5 13h4" />
    </>
  ),
  certificates: (
    <>
      <circle cx="12" cy="9" r="5.5" />
      <path d="m8.8 13.5-1.8 7 5-2.8 5 2.8-1.8-7" />
    </>
  ),
  namaz: <path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z" />,
  questionbank: (
    <>
      <path d="M6 3.5h9L19 7.5V20a.5.5 0 0 1-.5.5h-12A.5.5 0 0 1 6 20z" />
      <path d="M14.5 3.5v4.5H19" />
      <path d="M9.8 10.2a2.3 2.3 0 1 1 3.1 2.1c-.7.3-.9.7-.9 1.5" />
      <path d="M12 16.8h.01" />
    </>
  ),
  lessons: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2.5" />
      <path d="m10.5 9.5 5 2.5-5 2.5z" />
    </>
  ),
  quizzes: (
    <>
      <rect x="5" y="4" width="14" height="17" rx="2" />
      <path d="M9 4.5V3h6v1.5" />
      <path d="m9 13 2 2 4-4.5" />
    </>
  ),
  payroll: (
    <>
      <rect x="2.5" y="6" width="19" height="13" rx="2" />
      <path d="M16.5 12.5h.01M2.5 10h19" />
    </>
  ),
  home: (
    <>
      <path d="M3.5 10.5 12 3.5l8.5 7" />
      <path d="M5.5 9.5V20a.5.5 0 0 0 .5.5h12a.5.5 0 0 0 .5-.5V9.5" />
      <path d="M9.5 20.5v-6h5v6" />
    </>
  ),
  more: (
    <>
      <circle cx="5" cy="12" r="1.7" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.7" fill="currentColor" stroke="none" />
      <circle cx="19" cy="12" r="1.7" fill="currentColor" stroke="none" />
    </>
  ),
};

function Icon({ name, className }: { name: string; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className={cn("size-5 shrink-0", className)}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {PATHS[name] ?? PATHS.overview}
    </svg>
  );
}

function segmentOf(href: string): string {
  return href.split("/").filter(Boolean)[1] ?? "overview";
}

function Badge({ count }: { count?: number }) {
  if (!count) return null;
  return (
    <span
      data-testid="nav-unread-badge"
      className="ms-auto flex min-h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-danger px-1 text-[11px] font-bold text-danger-foreground"
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}

const focusRing = "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

function GroupedNav({
  groups,
  label,
  collapsed,
  openGroups,
  onToggleGroup,
  onNavigate,
  keepParam,
  kept,
}: {
  groups: ShellMenuGroup[];
  label: string;
  collapsed?: boolean;
  openGroups: ReadonlySet<NavGroupKey>;
  onToggleGroup: (key: NavGroupKey) => void;
  onNavigate?: () => void;
  keepParam?: string;
  kept: string | null;
}) {
  const pathname = usePathname();
  if (collapsed) {
    // Icon rail: every allowed item stays one click away, group named for AT/tooltip.
    return (
      <nav aria-label={label} className="flex flex-col items-center gap-1 px-2 py-3">
        {groups.flatMap((group) =>
          group.items.map((item) => {
            const active = navItemActive(item.href, pathname);
            if (item.disabled) return null;
            return (
              <Link
                key={item.href}
                href={navHref(item.href, keepParam, kept)}
                title={`${group.label}: ${item.label}`}
                aria-label={`${group.label}: ${item.label}`}
                aria-current={active ? "page" : undefined}
                onClick={onNavigate}
                className={cn(
                  "relative flex size-11 items-center justify-center rounded-lg",
                  focusRing,
                  active ? "bg-primary bg-[image:var(--primary-gradient)] text-primary-foreground shadow-[0_8px_18px_-8px_var(--primary)]" : "text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground",
                )}
              >
                <Icon name={segmentOf(item.href) in PATHS ? segmentOf(item.href) : group.key} />
                {item.badge ? (
                  <span className="absolute end-1 top-1 size-2.5 rounded-full bg-danger ring-2 ring-card" aria-hidden="true" />
                ) : null}
              </Link>
            );
          }),
        )}
      </nav>
    );
  }
  return (
    <nav aria-label={label} className="flex flex-col gap-1 px-3 py-3">
      {groups.map((group) => {
        const open = openGroups.has(group.key);
        const groupBadge = group.items.reduce((sum, item) => sum + (item.badge ?? 0), 0);
        const panelId = `shell-group-${group.key}`;
        return (
          <div key={group.key}>
            <button
              type="button"
              aria-expanded={open}
              aria-controls={panelId}
              onClick={() => onToggleGroup(group.key)}
              className={cn(
                "flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-start text-[11px] font-bold uppercase tracking-[0.09em] text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground",
                focusRing,
              )}
            >
              <Icon name={group.key} className="size-[18px]" />
              <span className="min-w-0 flex-1 truncate">{group.label}</span>
              {!open && groupBadge ? <Badge count={groupBadge} /> : null}
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className={cn("size-4 shrink-0 motion-safe:transition-transform", open && "rotate-180")}
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="m6 9 6 6 6-6" />
              </svg>
            </button>
            {open ? (
              <ul id={panelId} className="mb-1 ms-[21px] flex flex-col gap-0.5 border-s ps-2">
                {group.items.map((item) => (
                  <li key={item.href}>
                    <MenuItemLink item={item} pathname={pathname} keepParam={keepParam} kept={kept} onNavigate={onNavigate} />
                    {item.children?.length ? (
                      <ul className="ms-4 flex flex-col gap-0.5 border-s ps-2">
                        {item.children.map((child) => {
                          const active = navItemActive(child.href, pathname) && child.href !== item.href;
                          if (child.disabled) {
                            return (
                              <li key={child.href}>
                                <span aria-disabled="true" className="flex min-h-11 items-center px-2.5 text-sm text-muted-foreground/70">
                                  {child.label}
                                </span>
                              </li>
                            );
                          }
                          return (
                            <li key={child.href}>
                              <Link
                                href={navHref(child.href, keepParam, kept)}
                                aria-current={active ? "page" : undefined}
                                onClick={onNavigate}
                                className={cn(
                                  "flex min-h-11 items-center gap-2 rounded-md px-2.5 text-sm",
                                  focusRing,
                                  active ? "bg-muted font-semibold text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                                )}
                              >
                                <span className="min-w-0 flex-1 truncate">{child.label}</span>
                                <Badge count={child.badge} />
                              </Link>
                            </li>
                          );
                        })}
                      </ul>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        );
      })}
    </nav>
  );
}

function MenuItemLink({
  item,
  pathname,
  keepParam,
  kept,
  onNavigate,
}: {
  item: ShellMenuItem;
  pathname: string;
  keepParam?: string;
  kept: string | null;
  onNavigate?: () => void;
}) {
  const active = navItemActive(item.href, pathname);
  if (item.disabled) {
    return (
      <span aria-disabled="true" className="flex min-h-11 items-center gap-2.5 rounded-lg px-2.5 text-sm text-muted-foreground/70">
        <Icon name={segmentOf(item.href)} className="size-[18px]" />
        <span className="min-w-0 flex-1 truncate">{item.label}</span>
      </span>
    );
  }
  return (
    <Link
      href={navHref(item.href, keepParam, kept)}
      aria-current={active ? "page" : undefined}
      onClick={onNavigate}
      className={cn(
        "flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-sm font-medium transition-[background-color,color,box-shadow] duration-150",
        focusRing,
        active
          ? "bg-primary bg-[image:var(--primary-gradient)] font-semibold text-primary-foreground shadow-[0_8px_18px_-8px_var(--primary)]"
          : "text-foreground/85 hover:bg-muted hover:text-foreground",
      )}
    >
      <Icon name={segmentOf(item.href)} className="size-[18px]" />
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
      <Badge count={item.badge} />
    </Link>
  );
}

function MenuSearch({ groups, strings }: { groups: ShellMenuGroup[]; strings: ShellStrings }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const hits = useMemo(() => searchMenuItems(groups, query), [groups, query]);
  const listId = "shell-menu-search-results";
  const go = (href: string) => {
    setOpen(false);
    setQuery("");
    router.push(href);
  };
  return (
    <div className="relative order-10 min-w-0 flex-1 basis-40 md:order-none md:mx-auto md:max-w-xl md:basis-0">
      <label htmlFor="shell-menu-search" className="sr-only">
        {strings.searchLabel}
      </label>
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        className="pointer-events-none absolute start-3 top-1/2 size-[18px] -translate-y-1/2 text-muted-foreground"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      >
        <circle cx="11" cy="11" r="7" />
        <path d="m20 20-3.8-3.8" />
      </svg>
      <input
        id="shell-menu-search"
        type="search"
        role="combobox"
        aria-expanded={open && query.trim() !== ""}
        aria-controls={listId}
        aria-activedescendant={open && hits[highlight] ? `${listId}-${highlight}` : undefined}
        autoComplete="off"
        value={query}
        placeholder={strings.searchPlaceholder}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
          setHighlight(0);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => window.setTimeout(() => setOpen(false), 120)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && hits.length) {
            e.preventDefault();
            setHighlight((h) => Math.min(h + 1, hits.length - 1));
          } else if (e.key === "ArrowUp" && hits.length) {
            e.preventDefault();
            setHighlight((h) => Math.max(h - 1, 0));
          } else if (e.key === "Enter" && hits[highlight]) {
            e.preventDefault();
            go(hits[highlight].href);
          } else if (e.key === "Escape") {
            setOpen(false);
          }
        }}
        className="min-h-11 w-full rounded-xl border bg-muted/50 py-2 pe-3 ps-10 text-base shadow-[inset_0_1px_2px_color-mix(in_srgb,var(--primary)_6%,transparent)] outline-none transition-[background-color,border-color,box-shadow] duration-150 placeholder:text-muted-foreground/80 hover:border-primary/40 focus-visible:border-primary/50 focus-visible:bg-card focus-visible:shadow-[var(--shadow-card)] focus-visible:ring-2 focus-visible:ring-ring"
      />
      {open && query.trim() !== "" ? (
        <ul
          id={listId}
          role="listbox"
          aria-label={strings.searchLabel}
          className="absolute inset-x-0 top-full z-50 mt-1.5 max-h-80 overflow-y-auto rounded-xl border bg-card p-1.5 shadow-[var(--shadow-pop)]"
        >
          {hits.length === 0 ? (
            <li className="px-3 py-2.5 text-sm text-muted-foreground">{strings.searchNoResults}</li>
          ) : (
            hits.map((hit, i) => (
              <li key={`${hit.href}-${hit.label}`} id={`${listId}-${i}`} role="option" aria-selected={i === highlight}>
                <button
                  type="button"
                  onMouseEnter={() => setHighlight(i)}
                  onClick={() => go(hit.href)}
                  className={cn(
                    "flex min-h-11 w-full cursor-pointer flex-col items-start justify-center rounded-lg px-3 py-1.5 text-start transition-colors duration-150",
                    i === highlight ? "bg-muted" : "",
                  )}
                >
                  <span className="text-sm font-medium">{hit.label}</span>
                  <span className="text-xs text-muted-foreground">
                    {hit.parentLabel ? `${hit.groupLabel} · ${hit.parentLabel}` : hit.groupLabel}
                  </span>
                </button>
              </li>
            ))
          )}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * Professional portal chrome, one shell per device class:
 * - phone (<768): compact top bar, native bottom tab bar (Home + daily jobs
 *   + More) and the grouped drawer behind More / the menu button;
 * - tablet (768-1023): icon-rail sidebar so content keeps the width;
 * - desktop (1024+): full grouped sidebar (collapsible to the rail), top bar
 *   with menu search, notifications and the signed-in user, breadcrumbs.
 * Parent PWA keeps its own bottom bar and never renders this (see AppShell).
 */
export function ShellChrome({
  groups,
  title,
  userLabel,
  userInitials,
  brand,
  signOut,
  languageSwitcher,
  notifications,
  strings,
  keepParam,
  children,
}: {
  groups: ShellMenuGroup[];
  title: string;
  userLabel: string;
  userInitials: string;
  brand: ReactNode;
  signOut: ReactNode;
  /** English | اردو toggle (school areas only); absent on the platform console. */
  languageSwitcher?: ReactNode;
  notifications: { href: string; badge?: number } | null;
  strings: ShellStrings;
  keepParam?: string;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const kept = useSearchParams().get(keepParam ?? "");
  const [collapsed, setCollapsed] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const [openGroups, setOpenGroups] = useState<ReadonlySet<NavGroupKey>>(() => {
    const active = activeGroupKey(groups, pathname);
    return new Set<NavGroupKey>(["overview", ...(active ? [active] : [])]);
  });
  // Navigating into a section opens its group (the user can still close it
  // after) and closes the drawer. State adjusted during render, per React docs.
  const [lastPathname, setLastPathname] = useState(pathname);
  if (pathname !== lastPathname) {
    setLastPathname(pathname);
    const active = activeGroupKey(groups, pathname);
    if (active && !openGroups.has(active)) setOpenGroups(new Set([...openGroups, active]));
    if (drawer) setDrawer(false);
  }
  useEffect(() => {
    if (!drawer) return;
    closeButtonRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setDrawer(false);
        menuButtonRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [drawer]);
  const toggleGroup = (key: NavGroupKey) =>
    setOpenGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const crumbs = breadcrumbsFor(groups, pathname);
  const bottomItems = bottomNavItems(groups, strings.home);
  const bottomActive = bottomItems.some((item) => navItemActive(item.href, pathname));

  // "responsive" = the fixed sidebar: icon rail on tablet, full grouped nav
  // on desktop (rail again when the user collapses it). Both navs render and
  // CSS picks one; display:none keeps the hidden one out of the a11y tree.
  const sidebarBody = (mode: "responsive" | "drawer", onNavigate?: () => void) => (
    <>
      <div
        className={cn(
          "flex items-center gap-3 border-b bg-[linear-gradient(135deg,color-mix(in_srgb,var(--gradient)_20%,var(--card)),color-mix(in_srgb,var(--primary)_8%,var(--card))_70%)] px-4 py-4 shadow-[inset_0_-1px_0_color-mix(in_srgb,var(--primary)_18%,transparent)]",
          mode === "responsive" &&
            cn("justify-center px-2 [&_.shell-brand-text]:hidden", !collapsed && "lg:justify-start lg:px-4 lg:[&_.shell-brand-text]:block"),
          mode === "drawer" && "pe-14",
        )}
      >
        {brand}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {mode === "drawer" ? (
          <GroupedNav
            groups={groups}
            label={strings.menu}
            openGroups={openGroups}
            onToggleGroup={toggleGroup}
            onNavigate={onNavigate}
            keepParam={keepParam}
            kept={kept}
          />
        ) : (
          <>
            <div className={collapsed ? undefined : "lg:hidden"}>
              <GroupedNav
                groups={groups}
                label={strings.menu}
                collapsed
                openGroups={openGroups}
                onToggleGroup={toggleGroup}
                keepParam={keepParam}
                kept={kept}
              />
            </div>
            <div className={collapsed ? "hidden" : "hidden lg:block"}>
              <GroupedNav
                groups={groups}
                label={strings.menu}
                openGroups={openGroups}
                onToggleGroup={toggleGroup}
                keepParam={keepParam}
                kept={kept}
              />
            </div>
          </>
        )}
      </div>
      {/* Pinned footer: school/user, help and sign out stay at the bottom of
          the desktop sidebar, tablet/collapsed rail and phone drawer while
          the menu scrolls above them. One sign-out only (the profile menu
          no longer duplicates it); the rail shows avatar + icon sign out. */}
      <div
        data-testid="shell-sidebar-footer"
        className={cn(
          "shrink-0 border-t bg-[linear-gradient(180deg,transparent,color-mix(in_srgb,var(--primary)_7%,var(--card)))] px-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3",
          mode === "responsive" && "px-2 lg:px-3",
        )}
      >
        <div className={cn("flex flex-col gap-2.5", mode === "responsive" && "items-center", mode === "responsive" && !collapsed && "lg:items-stretch")}>
          <div className={cn("flex min-w-0 items-center gap-2.5", mode === "drawer" && "px-1", mode === "responsive" && !collapsed && "lg:px-1")}>
            <span
              aria-hidden="true"
              title={`${userLabel} · ${title}`}
              className="flex size-11 shrink-0 items-center justify-center rounded-full bg-primary bg-[image:var(--primary-gradient)] text-sm font-bold text-primary-foreground shadow-[0_6px_14px_-6px_var(--primary)] ring-2 ring-primary/30"
            >
              {userInitials}
            </span>
            <span className={cn("min-w-0 flex-1", mode === "responsive" && (collapsed ? "hidden" : "hidden lg:block"))}>
              <span className="block truncate text-sm font-semibold leading-tight">{userLabel}</span>
              <span className="block truncate text-xs text-muted-foreground">{title}</span>
            </span>
          </div>
          <p className={cn("items-start gap-2 rounded-xl bg-muted/60 px-3 py-2.5 text-xs leading-relaxed text-muted-foreground", mode === "drawer" ? "flex" : collapsed ? "hidden" : "hidden lg:flex")}>
            <span aria-hidden="true" className="flex size-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[11px] font-bold text-primary ring-1 ring-inset ring-primary/25">?</span>
            <span className="min-w-0">
              <span className="block font-semibold text-foreground">{strings.help}</span>
              {strings.helpHint}
            </span>
          </p>
          <div
            title={strings.signOut}
            className={cn(
              "relative",
              mode === "drawer" && "[&_button]:flex [&_button]:min-h-11 [&_button]:w-full [&_button]:items-center [&_button]:justify-center",
              mode === "responsive" &&
                "[&_button]:flex [&_button]:size-11 [&_button]:items-center [&_button]:justify-center [&_button]:rounded-xl [&_button]:p-0 [&_button]:text-[0px] [&_button]:leading-none",
              mode === "responsive" &&
                !collapsed &&
                "lg:[&_button]:min-h-11 lg:[&_button]:w-full lg:[&_button]:px-3 lg:[&_button]:py-2 lg:[&_button]:text-sm lg:[&_button]:leading-normal",
            )}
          >
            {signOut}
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              className={cn(
                "pointer-events-none absolute inset-0 m-auto size-5 rtl:-scale-x-100",
                mode === "drawer" ? "hidden" : !collapsed && "lg:hidden",
              )}
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M9 21H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3M16 17l5-5-5-5M21 12H9" />
            </svg>
          </div>
        </div>
      </div>
    </>
  );

  return (
    <div className="flex min-h-dvh [--fss-bottom-nav:4.5rem] md:[--fss-bottom-nav:0px] print:[--fss-bottom-nav:0px]">
      {/* Tablet rail / desktop sidebar */}
      <aside
        data-testid="shell-sidebar"
        className={cn(
          "sticky top-0 hidden h-dvh w-[76px] shrink-0 flex-col border-e bg-card shadow-[8px_0_28px_-18px_color-mix(in_srgb,var(--primary)_45%,transparent)] motion-safe:transition-[width] md:flex print:hidden",
          !collapsed && "lg:w-[264px] xl:w-[280px]",
        )}
      >
        {sidebarBody("responsive")}
      </aside>

      {/* Mobile drawer */}
      {drawer ? (
        <div className="fixed inset-0 z-50 md:hidden print:hidden">
          <button
            type="button"
            aria-label={strings.closeMenu}
            onClick={() => setDrawer(false)}
            className="absolute inset-0 cursor-pointer bg-black/50 backdrop-blur-[2px]"
          />
          <aside
            data-testid="shell-drawer"
            role="dialog"
            aria-modal="true"
            aria-label={strings.menu}
            className="shell-drawer-panel absolute inset-y-0 start-0 flex w-[320px] max-w-[88vw] flex-col bg-card pt-[env(safe-area-inset-top)] shadow-[var(--shadow-pop)]"
          >
            <button
              ref={closeButtonRef}
              type="button"
              aria-label={strings.closeMenu}
              onClick={() => {
                setDrawer(false);
                menuButtonRef.current?.focus();
              }}
              className={cn("absolute end-2 top-3 flex size-11 items-center justify-center cursor-pointer rounded-lg transition-colors duration-150 hover:bg-muted", focusRing)}
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="m6 6 12 12M18 6 6 18" />
              </svg>
            </button>
            {sidebarBody("drawer", () => setDrawer(false))}
          </aside>
        </div>
      ) : null}

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Phone: the bar scrolls away (bottom tabs stay); tablet/desktop it sticks. */}
        <header className="relative z-30 border-b bg-card/90 pt-[env(safe-area-inset-top)] shadow-[0_10px_28px_-22px_color-mix(in_srgb,var(--primary)_55%,transparent)] backdrop-blur-md md:sticky md:top-0 print:hidden">
          <div className="flex min-h-14 flex-wrap items-center gap-2 px-3 py-2 sm:gap-3 sm:px-4 md:min-h-16 md:px-5 lg:px-6">
            <button
              ref={menuButtonRef}
              type="button"
              aria-label={strings.openMenu}
              aria-expanded={drawer}
              onClick={() => setDrawer(true)}
              className={cn("flex size-11 shrink-0 items-center justify-center cursor-pointer rounded-lg transition-colors duration-150 hover:bg-muted md:hidden", focusRing)}
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M4 7h16M4 12h16M4 17h16" />
              </svg>
            </button>
            <button
              type="button"
              aria-label={collapsed ? strings.expandSidebar : strings.collapseSidebar}
              aria-expanded={!collapsed}
              onClick={() => setCollapsed((c) => !c)}
              className={cn("hidden size-11 shrink-0 items-center justify-center cursor-pointer rounded-lg transition-colors duration-150 hover:bg-muted lg:flex", focusRing)}
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
                <path d="M9.5 4.5v15" />
              </svg>
            </button>
            {/* School name lives in the sidebar on desktop; phone, tablet rail
                and the collapsed rail carry it here instead. */}
            <div className={cn("min-w-0 flex-1 md:max-w-44 md:flex-none lg:max-w-56", !collapsed && "lg:hidden")}>
              <p title={title} className="line-clamp-2 break-words text-[14px] font-bold leading-[1.2] tracking-tight sm:text-[15px]">{title}</p>
              <p className="hidden truncate text-xs text-muted-foreground sm:block lg:hidden">{userLabel}</p>
            </div>
            {/* Phone row break: search + language sit on their own row under
                menu/title/profile instead of squeezing the school name. */}
            <div aria-hidden="true" className="order-9 h-0 w-full md:hidden" />
            <MenuSearch groups={groups} strings={strings} />
            {languageSwitcher ? <div className="order-11 shrink-0 md:order-none">{languageSwitcher}</div> : null}
            {notifications ? (
              <Link
                href={notifications.href}
                aria-label={
                  notifications.badge
                    ? `${strings.notifications} (${strings.unread.replace("{count}", String(notifications.badge))})`
                    : strings.notifications
                }
                className={cn("relative flex size-11 shrink-0 items-center justify-center cursor-pointer rounded-lg transition-colors duration-150 hover:bg-muted", focusRing)}
              >
                <svg aria-hidden="true" viewBox="0 0 24 24" className="size-[22px]" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 3h-15z" />
                  <path d="M10 21a2.2 2.2 0 0 0 4 0" />
                </svg>
                {notifications.badge ? (
                  <span className="absolute end-1 top-1 flex min-h-5 min-w-5 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-bold text-danger-foreground ring-2 ring-card">
                    {notifications.badge > 99 ? "99+" : notifications.badge}
                  </span>
                ) : null}
              </Link>
            ) : null}
            <div className="relative shrink-0">
              <button type="button" aria-haspopup="menu" aria-expanded={profileOpen} aria-label={userLabel}
                onClick={() => setProfileOpen((o) => !o)}
                className={cn("flex min-h-11 items-center gap-2 rounded-full border bg-card py-1 pe-2.5 ps-1 shadow-sm transition hover:bg-muted", focusRing)}>
                <span aria-hidden="true" className="flex size-9 items-center justify-center rounded-full bg-primary bg-[image:var(--primary-gradient)] text-sm font-bold text-primary-foreground shadow-[0_6px_14px_-6px_var(--primary)] ring-2 ring-primary/35">{userInitials}</span>
                <span className="hidden max-w-[190px] truncate text-sm font-semibold lg:block">{userLabel}</span>
                <svg aria-hidden="true" viewBox="0 0 24 24" className={cn("size-4 text-muted-foreground transition", profileOpen && "rotate-180")} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="m6 9 6 6 6-6" /></svg>
              </button>
              {profileOpen ? (
                <>
                  <button type="button" aria-hidden="true" tabIndex={-1} className="fixed inset-0 z-40 cursor-default" onClick={() => setProfileOpen(false)} />
                  <div role="menu" className="absolute end-0 z-50 mt-2 w-64 max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-2xl border bg-card shadow-xl">
                    <div className="flex items-center gap-3 border-b bg-muted/40 px-4 py-3.5">
                      <span aria-hidden="true" className="flex size-11 shrink-0 items-center justify-center rounded-full bg-primary bg-[image:var(--primary-gradient)] font-bold text-primary-foreground">{userInitials}</span>
                      <div className="min-w-0"><p className="truncate font-semibold">{userLabel}</p><p title={title} className="line-clamp-2 break-words text-xs text-muted-foreground">{title}</p></div>
                    </div>
                    <p className="px-4 py-3 text-xs leading-relaxed text-muted-foreground">
                      <span className="block font-semibold text-foreground">{strings.help}</span>
                      {strings.helpHint}
                    </p>
                  </div>
                </>
              ) : null}
            </div>
          </div>
        </header>

        {crumbs.length > 1 ? (
          <nav aria-label={strings.breadcrumb} className="-mb-2 px-4 pt-2 sm:px-5 md:pt-3 lg:px-8 xl:px-10 print:hidden">
            <ol className="mx-auto flex w-full max-w-[1600px] flex-wrap items-center gap-1.5 text-sm text-muted-foreground 2xl:max-w-[1680px]">
              {crumbs.map((crumb, i) => (
                <li key={`${crumb.label}-${i}`} className="flex items-center gap-1.5">
                  {i > 0 ? <span aria-hidden="true">/</span> : null}
                  {crumb.href ? (
                    <Link href={crumb.href} className={cn("inline-flex min-h-11 min-w-11 items-center rounded px-2 hover:text-foreground hover:underline", focusRing)}>
                      {crumb.label}
                    </Link>
                  ) : (
                    <span aria-current={i === crumbs.length - 1 ? "page" : undefined} className={i === crumbs.length - 1 ? "font-semibold text-foreground" : undefined}>
                      {crumb.label}
                    </span>
                  )}
                </li>
              ))}
            </ol>
          </nav>
        ) : null}

        {/* Bottom padding clears the phone tab bar + home indicator. */}
        <main className="mx-auto w-full max-w-[1600px] flex-1 px-4 py-4 pb-[calc(5.75rem+env(safe-area-inset-bottom))] sm:px-5 md:p-6 lg:px-8 lg:py-7 xl:px-10 2xl:max-w-[1680px] print:p-0">
          {children}
        </main>
      </div>

      {/* Phone bottom tab bar: Home + daily jobs + More (the full drawer). */}
      {bottomItems.length > 0 ? (
        <nav
          aria-label={strings.quickMenu}
          data-testid="shell-bottom-nav"
          className="fixed inset-x-0 bottom-0 z-40 border-t bg-card/95 pb-[env(safe-area-inset-bottom)] shadow-[0_-8px_28px_-12px_color-mix(in_srgb,var(--primary)_45%,transparent)] backdrop-blur-md md:hidden print:hidden"
        >
          <ul
            className="mx-auto grid max-w-md"
            style={{ gridTemplateColumns: `repeat(${bottomItems.length + 1}, minmax(0, 1fr))` }}
          >
            {bottomItems.map((item) => {
              const active = navItemActive(item.href, pathname);
              const isHome = item.href.split("?")[0].split("/").filter(Boolean).length === 1;
              return (
                <li key={item.href} className="min-w-0">
                  <Link
                    href={navHref(item.href, keepParam, kept)}
                    aria-label={item.label}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "flex min-h-14 flex-col items-center justify-center gap-0.5 px-0.5 py-1.5 text-[11px] font-medium leading-tight outline-none transition-colors focus-visible:bg-muted",
                      active ? "text-primary" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <span
                      className={cn(
                        "relative flex items-center justify-center rounded-full px-3.5 py-0.5 transition-colors",
                        active ? "bg-primary bg-[image:var(--primary-gradient)] text-primary-foreground shadow-[0_6px_14px_-6px_var(--primary)]" : "bg-transparent",
                      )}
                    >
                      <Icon name={isHome ? "home" : segmentOf(item.href)} className="size-6" />
                      {item.badge ? (
                        <span className="absolute -end-1 -top-1 flex min-h-5 min-w-5 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-bold text-danger-foreground ring-2 ring-card">
                          {item.badge > 99 ? "99+" : item.badge}
                        </span>
                      ) : null}
                    </span>
                    <span className={cn("max-w-full truncate", (item.shortLabel ?? item.label).length > 10 && "text-[10px]")}>
                      {item.shortLabel ?? item.label}
                    </span>
                  </Link>
                </li>
              );
            })}
            <li className="min-w-0">
              <button
                type="button"
                aria-haspopup="dialog"
                aria-expanded={drawer}
                onClick={() => setDrawer(true)}
                className={cn(
                  "flex min-h-14 w-full cursor-pointer flex-col items-center justify-center gap-0.5 px-0.5 py-1.5 text-[11px] font-medium leading-tight outline-none transition-colors focus-visible:bg-muted",
                  !bottomActive ? "text-primary" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <span
                  className={cn(
                    "flex items-center justify-center rounded-full px-3.5 py-0.5 transition-colors",
                    !bottomActive ? "bg-primary bg-[image:var(--primary-gradient)] text-primary-foreground shadow-[0_6px_14px_-6px_var(--primary)]" : "bg-transparent",
                  )}
                >
                  <Icon name="more" className="size-6" />
                </span>
                <span className="max-w-full truncate">{strings.more}</span>
              </button>
            </li>
          </ul>
        </nav>
      ) : null}
    </div>
  );
}
