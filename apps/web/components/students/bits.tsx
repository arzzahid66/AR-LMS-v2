import { Fragment } from "react";
import { Pill } from "@/components/school/bits";
import { getT, type Locale } from "@/lib/i18n";

export const fullName = (p: { first_name: string; last_name?: string | null }) => [p.first_name, p.last_name].filter(Boolean).join(" ");

/** Round initials badge in the school's primary colour. */
export function Avatar({ name, size = "md" }: { name: string; size?: "md" | "lg" }) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join("");
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center rounded-full bg-primary/10 font-semibold text-primary ${size === "lg" ? "size-14 text-lg" : "size-10 text-sm"}`}
    >
      {initials}
    </span>
  );
}

export function StatusPill({ status, locale }: { status: "active" | "inactive" | "alumni"; locale?: Locale }) {
  const t = getT(locale);
  return <Pill tone={status === "active" ? "good" : status === "inactive" ? "warn" : "muted"}>{t(`acd.status.${status}`)}</Pill>;
}

/** "a · b · c" from names and numbers, each kept in its own text direction (Urdu names). Empty ones are left out. */
export function Joined({ parts }: { parts: (string | null | undefined)[] }) {
  return parts.filter(Boolean).map((part, i) => (
    <Fragment key={i}>
      {i > 0 ? " · " : null}
      <bdi>{part}</bdi>
    </Fragment>
  ));
}

/**
 * "Grade 5 - A · Roll 1" on the student detail card. Each part is bdi-isolated
 * and joined by a literal separator, never a logical margin (ms-*): in an RTL
 * page ms-2 is margin-right, so an English roll label rendered hard against
 * the section ("Grade 5 - ARoll 1") with the gap after it instead of before.
 */
export function EnrollmentLine({ className, sectionName, rollLabel }: { className: string; sectionName: string; rollLabel: string | null }) {
  return (
    <p className="text-base font-medium">
      <bdi>
        {className} - {sectionName}
      </bdi>
      {rollLabel ? (
        <span className="text-sm font-normal text-muted-foreground">
          {" · "}
          <bdi>{rollLabel}</bdi>
        </span>
      ) : null}
    </p>
  );
}

/** Label/value pair used on detail cards. */
export function Fact({ label, value }: { label: string; value: string | null | undefined }) {
  if (!value) return null;
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="break-words text-sm font-medium">
        <bdi>{value}</bdi>
      </dd>
    </div>
  );
}
