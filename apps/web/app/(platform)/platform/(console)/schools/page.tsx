import { SchoolsList, type SchoolRow } from "@/components/platform/schools-list";
import { ApiSchools } from "@/components/platform/api-schools";
import { getServerT } from "@/lib/i18n-server";
import { isApiMode } from "@/lib/tenant";
import { mockPlatformSchools, planName } from "@/mocks/platform";

// Planned API: GET /platform/tenants (one row per school, with plan and usage).
export default async function SchoolsPage({ searchParams }: { searchParams: Promise<{ q?: string; status?: string; offset?: string }> }) {
  if (isApiMode()) {
    const { q, status, offset } = await searchParams;
    return <ApiSchools q={(q ?? "").slice(0, 100)} status={status ?? ""} offset={Math.max(0, Math.floor(Number(offset)) || 0)} />;
  }
  const t = await getServerT();
  const rows: SchoolRow[] = mockPlatformSchools.map((s) => ({
    slug: s.tenant.slug,
    schoolCode: s.tenant.school_code,
    name: s.tenant.name,
    status: s.tenant.status,
    logoUrl: s.branding.logo_url,
    plan: planName(s.subscription.plan_id),
    branches: s.usage.branches_count,
    students: s.usage.students_count,
    staff: s.usage.staff_count,
    lastActivityAt: s.usage.last_activity_at,
  }));
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-xl font-semibold">{t("schools.title")}</h1>
      <SchoolsList rows={rows} />
    </div>
  );
}
