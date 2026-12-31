"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { AuthFormState } from "@/lib/auth/form-state";
import { fieldErrors } from "@/lib/auth/schemas";
import {
  bulkBody,
  bulkSchema,
  idcardsErrorKey,
  issueBody,
  issueSchema,
  normalizeManualCode,
  regenerateSchema,
  revokeSchema,
  type Direction,
  type IssuedCard,
  type PersonType,
  type ScanOut,
} from "@/lib/idcards/rules";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { errorDetail, scall } from "@/lib/school/api";
import { writeSignal } from "@/lib/school/write";
import { isApiMode } from "@/lib/tenant";
import { getServerT } from "@/lib/i18n-server";

// ID card writes (API mode). The API checks the module, the flag, permissions
// and branch scope; these actions only shape the form and translate refusals
// into plain words. Issue/bulk/regenerate answers carry the one-time token +
// manual code back to the form (data.issued, JSON) so the print sheet renders
// immediately — the token is never stored or shown again after that.

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

async function guard(): Promise<void> {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
}

function revalidateCards() {
  for (const path of ["/admin/idcards", "/admin/idcards/scan", "/teacher/idcards/scan"]) revalidatePath(path);
}

type WriteResult = { kind: string };

/** Shared ending: the issued cards for the print sheet, or a plain refusal. */
async function finish(
  result: WriteResult,
  status: number,
  detail: string,
  issued: IssuedCard[],
  skipped: number,
  values?: Record<string, string>,
): Promise<AuthFormState> {
  const t = await getServerT();
  if (result.kind === "ok") {
    return { done: true, values, data: { issued: JSON.stringify(issued), skipped: String(skipped) } };
  }
  if (status === 0 || status >= 500) return { error: t("id.err.lost"), values };
  return { error: t(idcardsErrorKey(status, detail)), values };
}

/** Issue one card; the answer opens the print sheet. */
export async function issueCard(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const values = {
    person_type: field(form, "person_type"),
    person_id: field(form, "person_id"),
    expires_on: field(form, "expires_on"),
  };
  const parsed = issueSchema(t).safeParse(values);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  let status = 0;
  let detail = "";
  let issued: IssuedCard[] = [];
  const result = await scall(async (client) => {
    const res = await client.POST("/api/v1/idcards/cards", { body: issueBody(parsed.data), signal: writeSignal() });
    status = res.response.status;
    detail = errorDetail(res.error);
    if (res.data) issued = [res.data];
    return res;
  });
  revalidateCards();
  return await finish(result, status, detail, issued, 0, values);
}

/** Bulk issue for a section / class / staff branch; print-ready answer. */
export async function bulkIssueCards(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const values = {
    target: field(form, "target"),
    section_id: field(form, "section_id"),
    class_id: field(form, "class_id"),
    branch_id: field(form, "branch_id"),
    expires_on: field(form, "expires_on"),
  };
  const parsed = bulkSchema(t).safeParse(values);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  let status = 0;
  let detail = "";
  let issued: IssuedCard[] = [];
  let skipped = 0;
  const result = await scall(async (client) => {
    const res = await client.POST("/api/v1/idcards/cards/bulk", {
      body: bulkBody(parsed.data),
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    if (res.data) {
      issued = res.data.issued;
      skipped = res.data.skipped;
    }
    return res;
  });
  revalidateCards();
  return await finish(result, status, detail, issued, skipped, values);
}

/** Regenerate one card (also the reprint path and the revoked-card revival). */
export async function regenerateCard(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const values = { card_id: field(form, "card_id"), expires_on: field(form, "expires_on") };
  const parsed = regenerateSchema(t).safeParse(values);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  let status = 0;
  let detail = "";
  let issued: IssuedCard[] = [];
  const result = await scall(async (client) => {
    const res = await client.POST("/api/v1/idcards/cards/{card_id}/regenerate", {
      params: {
        path: { card_id: parsed.data.card_id },
        query: { expires_on: parsed.data.expires_on || null },
      },
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    if (res.data) issued = [res.data];
    return res;
  });
  revalidateCards();
  return await finish(result, status, detail, issued, 0, values);
}

/** Revoke one card; it stops working at the gate at once. */
export async function revokeCard(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const values = { card_id: field(form, "card_id") };
  const parsed = revokeSchema(t).safeParse(values);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = await client.POST("/api/v1/idcards/cards/{card_id}/revoke", {
      params: { path: { card_id: parsed.data.card_id } },
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidateCards();
  if (result.kind === "ok") return { done: true, values, data: { notice: t("id.revokedDone") } };
  if (status === 0 || status >= 500) return { error: t("id.err.lost"), values };
  return { error: t(idcardsErrorKey(status, detail)), values };
}

export type PersonChoice = {
  id: string;
  name: string;
  no: string;
  /** Class · section · roll for a student; designation for staff (print line). */
  detail: string;
};

/**
 * Active people matching a search, for the single-issue picker. Students need
 * `students.view`, staff need `staff.view` (the API refuses otherwise and the
 * picker stays empty); branch scope is the API's.
 */
export async function searchPeople(
  personType: PersonType,
  query: string,
): Promise<{ people: PersonChoice[]; error?: string }> {
  await guard();
  const t = await getServerT();
  const q = query.trim().slice(0, 100);
  if (q.length < 2) return { people: [] };
  if (personType === "student") {
    const result = await scall((c) =>
      c.GET("/api/v1/students", {
        params: { query: { q, status: "active", page_size: 20 } },
        cache: "no-store",
        signal: writeSignal(),
      }),
    );
    if (result.kind !== "ok") return { people: [], error: t("id.noPicker") };
    return {
      people: result.data.items.map((s) => ({
        id: s.id,
        name: [s.first_name, s.last_name].filter(Boolean).join(" "),
        no: s.admission_no,
        detail: [
          s.class_name && s.section_name ? `${s.class_name} · ${s.section_name}` : s.class_name,
          s.roll_no !== null ? t("id.rollNo", { no: String(s.roll_no) }) : null,
        ]
          .filter(Boolean)
          .join(" · "),
      })),
    };
  }
  const result = await scall((c) =>
    c.GET("/api/v1/students/staff", {
      params: { query: { q, status: "active", page_size: 20 } },
      cache: "no-store",
      signal: writeSignal(),
    }),
  );
  if (result.kind !== "ok") return { people: [], error: t("id.noPicker") };
  return {
    people: result.data.items.map((s) => ({
      id: s.id,
      name: s.name,
      no: s.employee_no,
      detail: s.designation ?? "",
    })),
  };
}

export type ScanAnswer = { scan: ScanOut } | { error: string };

/** One gate scan: camera token or typed manual code, entry or exit. */
export async function scanCard(input: {
  branchId: string;
  direction: Direction;
  token?: string;
  manualCode?: string;
}): Promise<ScanAnswer> {
  await guard();
  const t = await getServerT();
  const token = input.token?.trim() ?? "";
  const manualCode = normalizeManualCode(input.manualCode ?? "");
  if (!token && manualCode.length < 6) return { error: t("id.err.code") };
  let status = 0;
  let detail = "";
  let scan: ScanOut | undefined;
  const result = await scall(async (client) => {
    const res = await client.POST("/api/v1/idcards/scan", {
      body: {
        branch_id: input.branchId,
        direction: input.direction,
        token: token || null,
        manual_code: token ? null : manualCode,
      },
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    scan = res.data;
    return res;
  });
  revalidateCards();
  if (result.kind === "ok" && scan) return { scan };
  if (status === 0 || status >= 500) return { error: t("id.err.lost") };
  return { error: t(idcardsErrorKey(status, detail)) };
}
