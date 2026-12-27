import { Suspense } from "react";
import { redirect } from "next/navigation";
import { AdminDashboard } from "@/components/admin/dashboard";
import { AdminDashboardPage, DashboardSkeleton } from "@/components/dashboard/admin-dashboard-page";
import { adminDashboardEnabled } from "@/lib/dashboard/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page() {
  if (!isApiMode()) return <AdminDashboard />; // mock mode: the prototype dashboard, unchanged
  // Flag off = today's behaviour exactly; the real dashboard replaces the redirect only when on.
  if (!adminDashboardEnabled(await getCurrentTenant())) redirect("/admin/settings");
  return (
    <Suspense fallback={<DashboardSkeleton />}>
      <AdminDashboardPage />
    </Suspense>
  );
}
