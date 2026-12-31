"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { AuthFormState } from "@/lib/auth/form-state";
import { fieldErrors } from "@/lib/auth/schemas";
import {
  certificatesErrorKey,
  issueBody,
  issueSchema,
  revokeSchema,
  templateBody,
  templateSchema,
  type IssuedCertificate,
  type StudentPick,
} from "@/lib/certificates/rules";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { errorDetail, scall } from "@/lib/school/api";
import { writeSignal } from "@/lib/school/write";
import { isApiMode } from "@/lib/tenant";
import { getServerT } from "@/lib/i18n-server";

// Certificate writes (API mode). The API checks the module, the flag,
// permissions and branch scope; these actions only shape the form and
// translate refusals into plain words. The issue answer carries the issued
// certificate back (data.issued, JSON) so the print sheet opens at once;
// the verify code is recomputable, so a reprint works any time.

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

async function guard(): Promise<void> {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
}

async function finish(
  kind: string,
  status: number,
  detail: string,
  values?: Record<string, string>,
  issued?: IssuedCertificate,
): Promise<AuthFormState> {
  const t = await getServerT();
  if (kind === "ok") {
    return { done: true, values, data: issued ? { issued: JSON.stringify(issued) } : undefined };
  }
  if (status === 0 || status >= 500) return { error: t("cert.err.lost"), values };
  return { error: t(certificatesErrorKey(status, detail)), values };
}

/** Create a template, or save an edited one when template_id is present. */
export async function saveTemplate(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const values = {
    template_id: field(form, "template_id"),
    name: field(form, "name"),
    kind: field(form, "kind"),
    title: field(form, "title"),
    body: field(form, "body"),
    orientation: field(form, "orientation"),
  };
  const parsed = templateSchema(t).safeParse(values);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = values.template_id
      ? await client.PATCH("/api/v1/certificates/templates/{template_id}", {
          params: { path: { template_id: values.template_id } },
          body: templateBody(parsed.data),
          signal: writeSignal(),
        })
      : await client.POST("/api/v1/certificates/templates", {
          body: templateBody(parsed.data),
          signal: writeSignal(),
        });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidatePath("/admin/certificates");
  return await finish(result.kind, status, detail, values);
}

/** Switch a template on/off (off = kept, but nothing new can be issued). */
export async function setTemplateActive(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const templateId = field(form, "template_id");
  const active = field(form, "active") === "true";
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = await client.POST("/api/v1/certificates/templates/{template_id}/active", {
      params: { path: { template_id: templateId }, query: { active } },
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidatePath("/admin/certificates");
  return await finish(result.kind, status, detail);
}

/** Issue one certificate; the answer opens the print sheet. */
export async function issueCertificate(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const values = {
    template_id: field(form, "template_id"),
    student_id: field(form, "student_id"),
    reason: field(form, "reason"),
    issued_on: field(form, "issued_on"),
  };
  const parsed = issueSchema(t).safeParse(values);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  let status = 0;
  let detail = "";
  let issued: IssuedCertificate | undefined;
  const result = await scall(async (client) => {
    const res = await client.POST("/api/v1/certificates/issue", {
      body: issueBody(parsed.data),
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    issued = res.data;
    return res;
  });
  revalidatePath("/admin/certificates");
  return await finish(result.kind, status, detail, values, issued);
}

/** Revoke an issued certificate with a reason (verification then says revoked). */
export async function revokeCertificate(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const values = { certificate_id: field(form, "certificate_id"), reason: field(form, "reason") };
  const parsed = revokeSchema(t).safeParse(values);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = await client.POST("/api/v1/certificates/issued/{certificate_id}/revoke", {
      params: { path: { certificate_id: values.certificate_id } },
      body: { reason: parsed.data.reason },
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidatePath("/admin/certificates");
  return await finish(result.kind, status, detail, values);
}

export type StudentSearch = { students: StudentPick[]; error?: string };

/** Student picker search for issuing, inside the caller's manage branches. */
export async function searchStudents(query: string): Promise<StudentSearch> {
  await guard();
  const t = await getServerT();
  const q = query.trim().slice(0, 100);
  if (!q) return { students: [] };
  const result = await scall((c) =>
    c.GET("/api/v1/certificates/students", {
      params: { query: { search: q } },
      cache: "no-store",
      signal: writeSignal(),
    }),
  );
  if (result.kind !== "ok") return { students: [], error: t("cert.err.search") };
  return { students: result.data };
}
