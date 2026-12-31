import { notFound } from "next/navigation";
import { CreateSchoolForm } from "@/components/platform/create-school-form";
import { PlatformUnavailable } from "@/components/platform/unavailable";
import { getServerT } from "@/lib/i18n-server";
import { load } from "@/lib/platform/api";
import { isApiMode } from "@/lib/tenant";

export default async function NewSchoolPage() {
  if (!isApiMode()) notFound(); // the prototype has no create screen
  const t = await getServerT();
  const plans = await load((c) => c.GET("/platform/v1/plans", { cache: "no-store" }));
  return (
    <div className="flex w-full flex-col gap-4">
      <h1 className="text-xl font-semibold">{t("platform.newSchool")}</h1>
      {plans ? <CreateSchoolForm plans={plans.filter((p) => p.is_active).map((p) => ({ id: p.id, name: p.name }))} /> : <PlatformUnavailable />}
    </div>
  );
}
