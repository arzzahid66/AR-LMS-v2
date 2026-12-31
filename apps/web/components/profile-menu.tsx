"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { LanguageSwitcher } from "@/components/language-switcher";
import type { Locale } from "@/lib/i18n";

const focusRing = "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

/**
 * Top-bar profile dropdown: the only account control in the bar. Language
 * choice and sign out live inside it, so the bar itself stays clean
 * (search, bell, avatar) on desktop and phone alike.
 */
export function ProfileMenu({
  title,
  userLabel,
  userInitials,
  languageLabel,
  locale,
  accountLinks,
  signOut,
  /** Parent header sits on the school gradient: lighter pill chrome. */
  onGradient = false,
}: {
  title: string;
  userLabel: string;
  userInitials: string;
  languageLabel: string;
  locale?: Locale;
  /** Own-account pages (My profile, Change password): account things live
      with the account, not in the school sidebar's Settings group. */
  accountLinks?: { href: string; label: string }[];
  signOut: ReactNode;
  onGradient?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative shrink-0">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={userLabel}
        onClick={() => setOpen((o) => !o)}
        className={cn(
          "flex min-h-11 cursor-pointer items-center gap-2 rounded-full border py-1 pe-2 ps-1 shadow-sm transition",
          onGradient
            ? "border-white/30 bg-white/10 text-primary-foreground hover:bg-white/20"
            : "bg-card hover:bg-muted",
          focusRing,
        )}
      >
        <span
          aria-hidden="true"
          className="flex size-9 items-center justify-center rounded-full bg-primary bg-[image:var(--primary-gradient)] text-sm font-bold text-primary-foreground shadow-[0_6px_14px_-6px_var(--primary)] ring-2 ring-primary/35"
        >
          {userInitials}
        </span>
        <span className="hidden max-w-[190px] truncate text-body font-semibold lg:block">{userLabel}</span>
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          className={cn("size-4 transition", onGradient ? "text-primary-foreground/80" : "text-muted-foreground", open && "rotate-180")}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      {open ? (
        <>
          <button type="button" aria-hidden="true" tabIndex={-1} className="fixed inset-0 z-40 cursor-default" onClick={() => setOpen(false)} />
          <div role="menu" className="glass-float absolute end-0 z-50 mt-2 w-72 max-w-[calc(100vw-2rem)] overflow-hidden rounded-2xl border text-foreground">
            <div className="flex items-center gap-3 border-b bg-muted/40 px-4 py-4">
              <span
                aria-hidden="true"
                className="flex size-11 shrink-0 items-center justify-center rounded-full bg-primary bg-[image:var(--primary-gradient)] font-bold text-primary-foreground"
              >
                {userInitials}
              </span>
              <div className="min-w-0">
                <p className="truncate font-semibold">{userLabel}</p>
                <p className="truncate text-caption text-muted-foreground">{title}</p>
              </div>
            </div>
            {accountLinks?.length ? (
              <div className="border-b p-2">
                {accountLinks.map((link) => (
                  <Link
                    key={link.href}
                    href={link.href}
                    role="menuitem"
                    onClick={() => setOpen(false)}
                    className="flex min-h-11 items-center rounded-xl px-3 text-sm font-medium hover:bg-muted"
                  >
                    {link.label}
                  </Link>
                ))}
              </div>
            ) : null}
            {locale ? (
              <div className="border-b px-4 py-3">
                <p className="mb-2 text-caption font-semibold uppercase tracking-wide text-muted-foreground">{languageLabel}</p>
                <LanguageSwitcher locale={locale} menu onPick={() => setOpen(false)} />
              </div>
            ) : null}
            <div className="border-t p-2 [&_button]:flex [&_button]:min-h-11 [&_button]:w-full [&_button]:items-center [&_button]:justify-center [&_button]:rounded-xl">
              {signOut}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
