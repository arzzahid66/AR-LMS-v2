import type { ReactNode } from "react";
import { PoweredBy } from "@/components/powered-by";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import type { ShellTenant } from "@/lib/tenant";
import { SchoolLogo } from "@/components/branding/school-logo";
import { SchoolBackground } from "@/components/branding/school-background";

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
      <div className="mx-auto flex w-fit max-w-full flex-col items-center gap-3 rounded-3xl bg-slate-900/50 px-6 py-4 text-center shadow-[0_18px_40px_-18px_rgba(15,23,42,0.65)] ring-1 ring-white/40 backdrop-blur-md">
        <SchoolLogo name={branding.short_name} logoUrl={branding.logo_url} size={72} className="rounded-2xl shadow-[0_14px_30px_-12px_var(--primary)] ring-1 ring-primary/25" />
        <h1 className="max-w-[20ch] text-balance break-words text-[clamp(21px,5.5vw,27px)] font-extrabold leading-[1.15] tracking-tight text-white [text-shadow:0_2px_12px_rgba(0,0,0,0.55)]">{tenant.name}</h1>
      </div>
      <Card className="relative overflow-hidden">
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
