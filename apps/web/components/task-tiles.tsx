import Link from "next/link";
import type { ReactNode } from "react";
import { getServerT } from "@/lib/i18n-server";
import type { HomeTask, HomeTaskKey } from "@/lib/home/tasks";
import { cn } from "@/lib/utils";

/**
 * "What do you want to do?" tiles for the teacher/parent homes — same tile
 * as the office dashboard (min 56px, plain verb, icon chip, neutral card on
 * the neutral background with the site-wide bevel; tiles stay solid, glass
 * is for chrome/secondary panels only). Renders
 * nothing when no door is open for this login.
 */
export async function TaskTiles({ tasks, className }: { tasks: HomeTask[]; className?: string }) {
  if (tasks.length === 0) return null;
  const t = await getServerT();
  return (
    <section aria-label={t("dash.tasks.title")} data-testid="home-tasks" className={cn("flex flex-col gap-2", className)}>
      <h2 className="text-base font-bold tracking-tight">{t("dash.tasks.title")}</h2>
      <nav
        aria-label={t("dash.tasks.title")}
        className={cn("grid grid-cols-2 gap-2 md:grid-cols-3", tasks.length === 1 && "grid-cols-1 md:grid-cols-1")}
      >
        {tasks.map((task) => (
          <Link
            key={task.key}
            href={task.href}
            className="card-hover group flex min-h-14 cursor-pointer items-center gap-2 rounded-2xl border bg-card px-2.5 py-2 text-[15px] font-semibold leading-relaxed shadow-[var(--shadow-card)] hover:bg-muted/40 sm:px-3 sm:text-body"
          >
            <span
              aria-hidden="true"
              className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-[linear-gradient(135deg,color-mix(in_srgb,var(--gradient)_24%,var(--card)),color-mix(in_srgb,var(--primary)_12%,var(--card)))] text-primary ring-1 ring-inset ring-primary/20 sm:size-10"
            >
              <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                {ICONS[task.key]}
              </svg>
            </span>
            <span className="min-w-0 flex-1 break-normal [hyphens:none]">{t(task.labelKey)}</span>
            <span
              aria-hidden="true"
              className="hidden shrink-0 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5 rtl:-scale-x-100 sm:block"
            >
              →
            </span>
          </Link>
        ))}
      </nav>
    </section>
  );
}

const ICONS: Record<HomeTaskKey, ReactNode> = {
  writeDiary: (
    <>
      <path d="M5 4a2 2 0 0 1 2-2h13v18H7a2 2 0 0 0-2 2z" />
      <path d="M5 18a2 2 0 0 1 2-2h13M9 7h6" />
    </>
  ),
  teacherMessages: (
    <>
      <path d="M21 12a8 8 0 0 1-8 8H4l2.3-2.9A8 8 0 1 1 21 12z" />
      <path d="M8.5 11h7M8.5 14h4" />
    </>
  ),
  parentMessage: (
    <>
      <path d="M21 12a8 8 0 0 1-8 8H4l2.3-2.9A8 8 0 1 1 21 12z" />
      <path d="M8.5 11h7M8.5 14h4" />
    </>
  ),
  myTimetable: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  payFees: (
    <>
      <path d="M6 3.5h12V20l-2-1.4L14 20l-2-1.4L10 20l-2-1.4L6 20z" />
      <path d="M9 8h6M9 11.5h6" />
    </>
  ),
  applyLeave: (
    <>
      <path d="M4 13h5l2 3h2l2-3h5v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z" />
      <path d="M4 13 6 4h12l2 9" />
    </>
  ),
};
