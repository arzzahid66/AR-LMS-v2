import { Suspense, type ReactNode } from "react";
import type { Viewport } from "next";
import { AppShell } from "@/components/app-shell";
import { ParentAlertsSync } from "@/components/parent/api-alerts";
import { ParentPwa, ParentPwaCleanup } from "@/components/parent/pwa";
import { SchoolStoreProvider } from "@/components/admin/school-store";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { announcementsEnabled } from "@/lib/announcements/flags";
import { diaryEnabled } from "@/lib/diary/flags";
import { timetableEnabled } from "@/lib/timetable/flags";
import { certificatesEnabled } from "@/lib/certificates/flags";
import { syllabusEnabled } from "@/lib/syllabus/flags";
import { liveClassesEnabled, lmsEnabled } from "@/lib/lms/flags";
import { onlineExamsEnabled } from "@/lib/onlineexams/flags";
import { parentAiTutorEnabled } from "@/lib/aitutor/flags";
import { parentChatEnabled } from "@/lib/chat/flags";
import { parentNamazEnabled } from "@/lib/namaz/flags";
import { parentUnread } from "@/lib/chat/data";
import { examsEnabled } from "@/lib/exams/flags";
import { logout } from "@/lib/auth/actions";
import { sessionOwner } from "@/lib/auth/api";
import { getT } from "@/lib/i18n";
import { getServerLocale } from "@/lib/i18n-server";
import { getChildren, parentUser } from "@/lib/parent/data";
import { parentPwaEnabled } from "@/lib/parent/pwa-flags";
import { ChildProvider } from "@/components/parent/child-switcher";
import { requireRole } from "@/lib/session";
import { enabledModules, getCurrentTenant, isApiMode } from "@/lib/tenant";
import { parentView } from "@/lib/views";
import { getSchoolData } from "@/mocks/school-data";

/** PWA only: fill the phone display so the bottom bar can pad for the home indicator.
 *  Flag off keeps the root viewport exactly (fields merge, see generate-viewport docs). */
export async function generateViewport(): Promise<Viewport> {
  try {
    return isApiMode() && parentPwaEnabled(await getCurrentTenant()) ? { viewportFit: "cover" } : {};
  } catch {
    return {};
  }
}

export default async function ParentLayout({ children }: { children: ReactNode }) {
  if (isApiMode()) return <ApiParentLayout>{children}</ApiParentLayout>;
  const role = await requireRole(["parent"]);
  const school = await getCurrentTenant();
  return (
    <AppShell role={role} school={school} locale={await getServerLocale()}>
      {/* Only this parent's own children go to the browser. */}
      <SchoolStoreProvider initial={parentView(getSchoolData(school.tenant.slug))} role={role} modules={enabledModules(school)}>
        <ChildProvider>{children}</ChildProvider>
      </SchoolStoreProvider>
    </AppShell>
  );
}

// API mode: the real parent app. No mock data is read or sent here. A school without the parent app
// (flag off) or without the child list (module `students` off): the API says 403, and the parent gets
// one page and the sign-out button.
async function ApiParentLayout({ children }: { children: ReactNode }) {
  const locale = await getServerLocale();
  const t = getT(locale);
  const me = await parentUser("/parent");
  const school = await getCurrentTenant();
  const childrenResult = await getChildren();
  const off = childrenResult.kind === "forbidden";
  // Server-rendered unread badge (no polling): refreshed on every page load.
  const chatBadge =
    !off && parentChatEnabled(school) && childrenResult.kind === "ok"
      ? await parentUnread(childrenResult.data.map((c) => c.id))
      : 0;
  const modules = enabledModules(school);
  const noList = school.feature_flags.includes("parent_portal") && !modules.includes("students");
  const pwa = parentPwaEnabled(school);
  const owner = await sessionOwner(me.id);
  const menu = off
    ? []
    : [
        { href: "/parent", label: t("nav.home") },
        ...(modules.includes("attendance")
          ? [{ href: "/parent/attendance", label: t("nav.attendance"), shortLabel: t("nav.attendanceShort") }]
          : []),
        ...(modules.includes("fees") ? [{ href: "/parent/fees", label: t("nav.fees") }] : []),
        // Messages sits with the daily tabs, not at the end: a crowded bottom bar
        // (>8 sections) scrolls sideways at 360px, and the unread badge must be
        // visible without scrolling.
        ...(parentChatEnabled(school)
          ? [{ href: "/parent/chat", label: t("nav.chat"), shortLabel: t("nav.chatShort"), badge: chatBadge || undefined }]
          : []),
        // Namaz is a daily tab too: at the end it sat off-screen in a crowded
        // (>8, scrolling) bottom bar at 360px, so families would not find it.
        ...(parentNamazEnabled(school)
          ? [{ href: "/parent/namaz", label: t("nav.namaz"), shortLabel: t("nav.namazShort") }]
          : []),
        ...(announcementsEnabled(school)
          ? [{ href: "/parent/announcements", label: t("nav.announcements"), shortLabel: t("nav.announcementsShort") }]
          : []),
        ...(diaryEnabled(school) ? [{ href: "/parent/diary", label: t("nav.diary"), shortLabel: t("nav.diaryShort") }] : []),
        ...(timetableEnabled(school) ? [{ href: "/parent/timetable", label: t("nav.timetable"), shortLabel: t("nav.timetableShort") }] : []),
        ...(examsEnabled(school) ? [{ href: "/parent/exams", label: t("nav.exams"), shortLabel: t("nav.examsShort") }] : []),
        ...(certificatesEnabled(school)
          ? [{ href: "/parent/certificates", label: t("nav.certificates"), shortLabel: t("nav.certificatesShort") }]
          : []),
        ...(syllabusEnabled(school)
          ? [{ href: "/parent/syllabus", label: t("nav.syllabus"), shortLabel: t("nav.syllabusShort") }]
          : []),
        ...(lmsEnabled(school)
          ? [{ href: "/parent/lessons", label: t("nav.lessons"), shortLabel: t("nav.lessonsShort") }]
          : []),
        ...(liveClassesEnabled(school)
          ? [{ href: "/parent/live-classes", label: t("nav.liveClasses"), shortLabel: t("nav.liveClassesShort") }]
          : []),
        ...(onlineExamsEnabled(school)
          ? [{ href: "/parent/quizzes", label: t("nav.quizzes"), shortLabel: t("nav.quizzesShort") }]
          : []),
        ...(parentAiTutorEnabled(school)
          ? [{ href: "/parent/tutor", label: t("nav.tutor"), shortLabel: t("nav.tutorShort") }]
          : []),
        { href: "/parent/more", label: t("pp.more") },
      ];
  return (
    <AppShell role="parent" school={school} menu={menu} keepParam="child" signOutAction={logout} owner={owner} bottomNav={pwa && !off} locale={locale}>
      {/* Flag off must reach installed phones even when the parent app itself is off
          (portal/module off): cleanup mounts on the off card too. */}
      {!pwa ? <ParentPwaCleanup slug={school.tenant.slug} owner={owner} /> : null}
      {off ? (
        <Card role="alert" className="max-w-md">
          <CardTitle>{t(noList ? "pp.noList.title" : "pp.off.title")}</CardTitle>
          <CardDescription>{t(noList ? "pp.noList.body" : "pp.off.body")}</CardDescription>
        </Card>
      ) : (
        <>
          {/* Re-sending this phone to the school must not hold back the page. */}
          <Suspense fallback={null}>
            <ParentAlertsSync />
          </Suspense>
          {pwa ? <ParentPwa slug={school.tenant.slug} owner={owner} /> : null}
          {children}
        </>
      )}
    </AppShell>
  );
}
