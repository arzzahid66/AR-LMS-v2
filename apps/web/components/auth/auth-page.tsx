import type { ReactNode } from "react";
import { PoweredBy } from "@/components/powered-by";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import type { ShellTenant } from "@/lib/tenant";
import { SchoolLogo } from "@/components/branding/school-logo";
import { SchoolBackground } from "@/components/branding/school-background";
import { SchoolCodeChip } from "@/components/platform/school-code-chip";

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
    <><SchoolBackground url={branding.background_on_login ? branding.background_url : null} variant="login" />
    <main className="relative mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center gap-4 px-4 py-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-[max(1.5rem,env(safe-area-inset-top))] sm:p-6">
      <div className="flex flex-col items-center gap-3 text-center">
        <SchoolLogo name={branding.short_name} logoUrl={branding.logo_url} size={72} className="rounded-2xl shadow-[0_14px_30px_-12px_var(--primary)] ring-1 ring-primary/25" />
        <h1 className={`text-heading font-bold tracking-tight ${branding.background_on_login && branding.background_url ? "text-[color-mix(in_srgb,var(--primary)_55%,#052e16)] [text-shadow:-1.5px_0_0_#fff,1.5px_0_0_#fff,0_-1.5px_0_#fff,0_1.5px_0_#fff,-1px_-1px_0_#fff,1px_-1px_0_#fff,-1px_1px_0_#fff,1px_1px_0_#fff,0_2px_10px_rgba(255,255,255,0.95)]" : ""}`}>{tenant.name}</h1>
        <p className="text-sm text-muted-foreground"><SchoolCodeChip code={tenant.school_code} label="code" /></p>
      </div>
      <Card className="ambient-surface relative overflow-hidden">
        <span aria-hidden="true" className="absolute inset-x-0 top-0 h-1 bg-primary bg-[image:var(--primary-gradient)]" />
        <CardTitle>{title}</CardTitle>
        {description ? <CardDescription>{description}</CardDescription> : null}
        {children}
      </Card>
      {footer}
      {branding.show_powered_by ? <PoweredBy /> : null}
    </main></>
  );
}
