import type { ReactNode } from "react";
import { PoweredBy } from "@/components/powered-by";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import type { ShellTenant } from "@/lib/tenant";
import { SchoolLogo } from "@/components/branding/school-logo";

/** School-branded frame for the sign-in screens (phone first: one column, full width up to 28rem). */
export function AuthPage({
  school,
  title,
  description,
  children,
  footer,
}: {
  school: ShellTenant;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const { tenant, branding } = school;
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center gap-4 p-4">
      <div className="flex flex-col items-center gap-3 text-center">
        <SchoolLogo name={branding.short_name} logoUrl={branding.logo_url} size={72} className="rounded-xl" />
        <h1 className="text-xl font-semibold">{tenant.name}</h1>
      </div>
      <Card>
        <CardTitle>{title}</CardTitle>
        {description ? <CardDescription>{description}</CardDescription> : null}
        {children}
      </Card>
      {footer}
      {branding.show_powered_by ? <PoweredBy /> : null}
    </main>
  );
}
