import Link from "next/link";
import { CardStatus, CardsEmpty, CardsSection } from "@/components/idcards/bits";
import { BulkForm, CardActions, IssueForm } from "@/components/idcards/forms";
import type { PrintSchool } from "@/components/idcards/print-sheet";
import { PageHeader, Pill } from "@/components/school/bits";
import { LoadProblem, NoAccess } from "@/components/school/server-bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { requireUser } from "@/lib/auth/api";
import { formatDate, formatDateTime } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { loadCardPickers } from "@/lib/idcards/pickers";
import {
  canManageCards,
  canScanCards,
  canViewCards,
  cardClassLine,
  personNoKey,
  scanAccepted,
  scanResultKey,
  uuidParam,
  type ScanResult,
} from "@/lib/idcards/rules";
import { scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";
import { getCurrentTenant } from "@/lib/tenant";
import { cn } from "@/lib/utils";

const shell = "flex w-full flex-col gap-6 [overflow-wrap:anywhere]";
const get = () => ({ cache: "no-store" as const, signal: signal() });
const PAGE_SIZE = 50;

export type CardsQuery = {
  q?: string;
  person?: string;
  status?: string;
  branch?: string;
  section?: string;
  page?: string;
  day?: string;
  direction?: string;
  result?: string;
};

const RESULTS: ScanResult[] = [
  "marked_present",
  "already_present",
  "exit_recorded",
  "duplicate",
  "revoked",
  "expired",
  "branch_mismatch",
  "inactive_person",
  "no_enrollment",
];

/**
 * Office ID cards: search/filter the cards, issue one or many (print sheet
 * opens from the answer), regenerate/revoke with a confirm, and the gate
 * scan log. Reads need idcards.view; writes follow idcards.manage and the
 * API re-checks branch scope for every one.
 */
export async function OfficeCardsPage({ query }: { query: CardsQuery }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const me = await requireUser("/admin/idcards");
  if (!canViewCards(me.permissions) && !canManageCards(me.permissions)) return <NoAccess />;
  const manage = canManageCards(me.permissions);
  const q = (query.q ?? "").trim().slice(0, 100);
  const person = query.person === "student" || query.person === "staff" ? query.person : undefined;
  const status = query.status === "active" || query.status === "revoked" ? query.status : undefined;
  const branchId = uuidParam(query.branch);
  const sectionId = uuidParam(query.section);
  const page = Math.max(1, Number.parseInt(query.page ?? "1", 10) || 1);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(query.day ?? "") ? query.day : undefined;
  const direction = query.direction === "entry" || query.direction === "exit" ? query.direction : undefined;
  const result = RESULTS.find((r) => r === query.result);

  const [cards, scans, school] = await Promise.all([
    scall((c) =>
      c.GET("/api/v1/idcards/cards", {
        ...get(),
        params: {
          query: {
            person_type: person,
            status,
            branch_id: branchId,
            section_id: sectionId,
            search: q || undefined,
            page,
            page_size: PAGE_SIZE,
          },
        },
      }),
    ),
    canViewCards(me.permissions)
      ? scall((c) =>
          c.GET("/api/v1/idcards/scans", {
            ...get(),
            params: { query: { branch_id: branchId, day, direction, result, page_size: PAGE_SIZE } },
          }),
        )
      : null,
    getCurrentTenant(),
  ]);

  const header = (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <PageHeader title={t("id.title")} description={t("id.desc")} />
      {canScanCards(me.permissions) ? (
        <Link href="/admin/idcards/scan" className={cn(buttonVariants(), "px-6")}>
          {t("id.gateScan")}
        </Link>
      ) : null}
    </div>
  );
  if (cards.kind !== "ok") {
    return (
      <div className={shell}>
        {header}
        <LoadProblem result={cards} />
      </div>
    );
  }

  const seen = [...cards.data.items, ...(scans?.kind === "ok" ? scans.data.items : [])];
  const pickers = await loadCardPickers(me, seen, t("id.yourBranch"));
  const printSchool: PrintSchool = {
    name: school.tenant.name,
    shortName: school.branding.short_name,
    logoUrl: school.branding.logo_url,
  };
  const filtered = Boolean(q || person || status || branchId || sectionId);
  const pages = Math.max(1, Math.ceil(cards.data.total / PAGE_SIZE));
  const pageLink = (p: number) => {
    const sp = new URLSearchParams();
    if (q) sp.set("q", q);
    if (person) sp.set("person", person);
    if (status) sp.set("status", status);
    if (branchId) sp.set("branch", branchId);
    if (sectionId) sp.set("section", sectionId);
    if (day) sp.set("day", day);
    if (direction) sp.set("direction", direction);
    if (result) sp.set("result", result);
    sp.set("page", String(p));
    return `/admin/idcards?${sp.toString()}`;
  };

  return (
    <div className={shell}>
      {header}
      {!manage ? (
        <Card>
          <CardDescription>{t("id.viewOnly")}</CardDescription>
        </Card>
      ) : null}

      {manage ? (
        <CardsSection title={t("id.issue")} hint={t("id.issueHint")} className="print:hidden">
          <Card className="border-s-4 border-s-primary">
            <IssueForm
              school={printSchool}
              canStudents={can(me.permissions, "students.view")}
              canStaff={can(me.permissions, "staff.view")}
            />
          </Card>
        </CardsSection>
      ) : null}

      {manage ? (
        <CardsSection title={t("id.bulk")} hint={t("id.bulkHint")} className="print:hidden">
          <Card>
            <BulkForm school={printSchool} branches={pickers.branches} classes={pickers.classes} />
          </Card>
        </CardsSection>
      ) : null}

      <CardsSection title={t("id.cards")} hint={t("id.cardsHint")}>
        <form method="get" action="/admin/idcards" role="search" className="grid grid-cols-2 items-end gap-3 print:hidden md:grid-cols-[2fr_1fr_1fr_1fr_1fr_auto]">
          <label className="col-span-2 flex flex-col gap-1 text-sm font-medium md:col-span-1">
            {t("id.search")}
            <input type="search" name="q" defaultValue={q} className={fieldClass} />
          </label>
          <label className="flex flex-col gap-1 text-sm font-medium">
            {t("id.personType")}
            <select name="person" defaultValue={person ?? ""} className={fieldClass}>
              <option value="">{t("id.allPeople")}</option>
              <option value="student">{t("id.students")}</option>
              <option value="staff">{t("id.staffPlural")}</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm font-medium">
            {t("id.status")}
            <select name="status" defaultValue={status ?? ""} className={fieldClass}>
              <option value="">{t("id.allStatuses")}</option>
              <option value="active">{t("id.status.active")}</option>
              <option value="revoked">{t("id.status.revoked")}</option>
            </select>
          </label>
          {pickers.branches.length > 1 ? (
            <label className="flex flex-col gap-1 text-sm font-medium">
              {t("id.branch")}
              <select name="branch" defaultValue={branchId ?? ""} className={fieldClass}>
                <option value="">{t("id.allBranches")}</option>
                {pickers.branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {pickers.classes.length > 0 ? (
            <label className="flex flex-col gap-1 text-sm font-medium">
              {t("id.section")}
              <select name="section" defaultValue={sectionId ?? ""} className={fieldClass}>
                <option value="">{t("id.allSections")}</option>
                {pickers.classes.flatMap((c) =>
                  c.sections.map((s) => (
                    <option key={s.id} value={s.id}>
                      {c.name} · {s.name}
                    </option>
                  )),
                )}
              </select>
            </label>
          ) : null}
          <button type="submit" className={buttonVariants({ variant: "outline" })}>
            {t("id.searchBtn")}
          </button>
        </form>

        <p className="text-sm text-muted-foreground" aria-live="polite">
          {t("id.count", { shown: String(cards.data.items.length), total: String(cards.data.total) })}
        </p>

        {cards.data.items.length === 0 ? (
          <CardsEmpty
            title={filtered ? t("id.noMatch") : t("id.noCards")}
            hint={filtered ? undefined : manage ? t("id.noCardsHint") : undefined}
          />
        ) : (
          <ul className="flex flex-col gap-2">
            {cards.data.items.map((card) => (
              <li
                key={card.id}
                data-testid="idcard-row"
                className="flex flex-col gap-2 rounded-xl border border-s-4 border-s-primary bg-card p-4 shadow-sm"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <p className="min-w-0 flex-1 basis-48 break-words font-semibold">
                    <bdi>{card.person_name}</bdi>
                    <span className="font-normal text-muted-foreground">
                      {" · "}
                      {t(personNoKey(card.person_type), { no: card.person_no })}
                    </span>
                  </p>
                  <Pill tone="muted">{t(card.person_type === "student" ? "id.student" : "id.staff")}</Pill>
                  <CardStatus status={card.status} />
                </div>
                <p className="text-sm text-muted-foreground">
                  {cardClassLine(card, t)}
                  {" · "}
                  {card.branch_name}
                  {" · "}
                  {t("id.generation", { n: String(card.generation) })}
                  {" · "}
                  {card.regenerated_at
                    ? t("id.regeneratedOn", { date: formatDateTime(card.regenerated_at, locale) })
                    : t("id.issuedOn", { date: formatDateTime(card.issued_at, locale) })}
                  {card.expires_on ? ` · ${t("id.expiresOn", { date: formatDate(card.expires_on, locale) })}` : ""}
                  {card.revoked_at ? ` · ${t("id.revokedOn", { date: formatDateTime(card.revoked_at, locale) })}` : ""}
                </p>
                {manage ? <CardActions school={printSchool} card={card} /> : null}
              </li>
            ))}
          </ul>
        )}

        {pages > 1 ? (
          <nav aria-label={t("id.cards")} className="flex flex-wrap gap-2 print:hidden">
            {page > 1 ? (
              <Link href={pageLink(page - 1)} className={buttonVariants({ variant: "outline" })}>
                {t("common.back")}
              </Link>
            ) : null}
            {page < pages ? (
              <Link href={pageLink(page + 1)} className={buttonVariants({ variant: "outline" })}>
                {t("common.next")}
              </Link>
            ) : null}
          </nav>
        ) : null}
        {filtered ? (
          <Link href="/admin/idcards" className={cn(buttonVariants({ variant: "ghost" }), "self-start print:hidden")}>
            {t("id.clear")}
          </Link>
        ) : null}
      </CardsSection>

      {canViewCards(me.permissions) ? (
        <CardsSection title={t("id.scans")} hint={t("id.scansHint")}>
          <form method="get" action="/admin/idcards" className="grid grid-cols-2 items-end gap-3 print:hidden md:grid-cols-[1fr_1fr_1fr_auto]">
            {q ? <input type="hidden" name="q" value={q} /> : null}
            {person ? <input type="hidden" name="person" value={person} /> : null}
            {status ? <input type="hidden" name="status" value={status} /> : null}
            {branchId ? <input type="hidden" name="branch" value={branchId} /> : null}
            {sectionId ? <input type="hidden" name="section" value={sectionId} /> : null}
            <label className="flex flex-col gap-1 text-sm font-medium">
              {t("id.scanDay")}
              <input type="date" name="day" defaultValue={day ?? ""} className={fieldClass} />
            </label>
            <label className="flex flex-col gap-1 text-sm font-medium">
              {t("id.direction")}
              <select name="direction" defaultValue={direction ?? ""} className={fieldClass}>
                <option value="">{t("id.allDirections")}</option>
                <option value="entry">{t("id.entry")}</option>
                <option value="exit">{t("id.exit")}</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm font-medium">
              {t("id.result")}
              <select name="result" defaultValue={result ?? ""} className={fieldClass}>
                <option value="">{t("id.allResults")}</option>
                {RESULTS.map((r) => (
                  <option key={r} value={r}>
                    {t(scanResultKey(r))}
                  </option>
                ))}
              </select>
            </label>
            <button type="submit" className={buttonVariants({ variant: "outline" })}>
              {t("id.searchBtn")}
            </button>
          </form>

          {scans === null || scans.kind !== "ok" ? (
            scans ? (
              <LoadProblem result={scans} />
            ) : null
          ) : scans.data.items.length === 0 ? (
            <CardsEmpty title={t("id.noScans")} hint={t("id.noScansHint")} />
          ) : (
            <ul className="flex flex-col gap-2">
              {scans.data.items.map((scan) => (
                <li
                  key={scan.id}
                  data-testid="scan-row"
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border bg-card p-4 shadow-sm"
                >
                  <span className="min-w-0 flex-1 basis-48">
                    <span className="block break-words font-semibold">
                      <bdi>{scan.person_name}</bdi>
                      <span className="font-normal text-muted-foreground">
                        {" · "}
                        {t(personNoKey(scan.person_type), { no: scan.person_no })}
                      </span>
                    </span>
                    <span className="block text-sm text-muted-foreground">
                      {formatDateTime(scan.scanned_at, locale)}
                      {" · "}
                      {t(scan.direction === "entry" ? "id.entry" : "id.exit")}
                      {" · "}
                      {t(scan.method === "qr" ? "id.method.qr" : "id.method.manual")}
                      {" · "}
                      {scan.branch_name}
                      {scan.scanned_by_name ? ` · ${t("id.scannedBy", { name: scan.scanned_by_name })}` : ""}
                    </span>
                  </span>
                  <Pill tone={scanAccepted(scan.result) ? "good" : "warn"}>{t(scanResultKey(scan.result))}</Pill>
                </li>
              ))}
            </ul>
          )}
        </CardsSection>
      ) : null}
    </div>
  );
}
