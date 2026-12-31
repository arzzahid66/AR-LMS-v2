import { Pill } from "@/components/school/bits";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { getServerT } from "@/lib/i18n-server";
import { cn } from "@/lib/utils";

/** Card status pill: active green, revoked quiet. */
export async function CardStatus({ status }: { status: string }) {
  const t = await getServerT();
  return <Pill tone={status === "active" ? "good" : "muted"}>{t(status === "active" ? "id.status.active" : "id.status.revoked")}</Pill>;
}

/** Empty state card (plain words + what to do next). */
export function CardsEmpty({ title, hint }: { title: string; hint?: string }) {
  return (
    <Card>
      <CardTitle>{title}</CardTitle>
      {hint ? <CardDescription>{hint}</CardDescription> : null}
    </Card>
  );
}

/** Loading skeleton for ID card screens (route `loading.tsx`). */
export function CardsSkeleton() {
  return (
    <div className="flex w-full flex-col gap-4" aria-busy="true">
      <div className="h-7 w-56 animate-pulse rounded-md bg-muted" />
      <div className="h-4 w-80 max-w-full animate-pulse rounded-md bg-muted" />
      <div className="grid grid-cols-2 gap-3">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-24 animate-pulse rounded-xl border bg-card" />
        ))}
      </div>
    </div>
  );
}

/** Section heading with its plain-words hint. */
export function CardsSection({
  title,
  hint,
  children,
  className,
}: {
  title: string;
  hint?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section aria-label={title} className={cn("flex flex-col gap-3", className)}>
      <div>
        <h2 className="text-base font-semibold">{title}</h2>
        {hint ? <p className="text-sm text-muted-foreground">{hint}</p> : null}
      </div>
      {children}
    </section>
  );
}
