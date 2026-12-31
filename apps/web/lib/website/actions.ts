"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createApiClient } from "@fss/api-client";
import type { AuthFormState } from "@/lib/auth/form-state";
import { currentClientIp } from "@/lib/client-ip-server";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { errorDetail, scall, UUID_RE } from "@/lib/school/api";
import { writeSignal } from "@/lib/school/write";
import { currentTenantSelection, isApiMode, schoolHeaders } from "@/lib/tenant";
import { INQUIRY_STATUSES, websiteErrorKey, type InquiryStatus } from "@/lib/website/rules";
import { getServerT } from "@/lib/i18n-server";

// School website writes (API mode). The API checks module, flag and
// permission (office) or honeypot/rate-limit/consent/admissions window
// (public form); these actions only shape the form and translate
// refusals into plain words. Nothing is stored in the browser: on
// failure the typed values return to the same screen only.

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

async function guard(): Promise<void> {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
}

async function finish(kind: string, status: number, detail: string, values?: Record<string, string>): Promise<AuthFormState> {
  const t = await getServerT();
  if (kind === "ok") return { done: true, values };
  if (status === 0 || status >= 500) return { error: t("website.err.lost"), values };
  return { error: t(websiteErrorKey(status, detail)), values };
}

const orNull = (value: string) => (value.trim() ? value.trim() : null);

/** Office: replace the public page text + admissions window in one save. */
export async function saveWebsiteSettings(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const values = {
    headline: field(form, "headline"),
    about: field(form, "about"),
    admissions_open: field(form, "admissions_open"),
    admissions_opens_on: field(form, "admissions_opens_on"),
    admissions_closes_on: field(form, "admissions_closes_on"),
    contact_phone: field(form, "contact_phone"),
    contact_email: field(form, "contact_email"),
    contact_address: field(form, "contact_address"),
  };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = await client.PUT("/api/v1/website/settings", {
      body: {
        headline: orNull(values.headline),
        about: orNull(values.about),
        admissions_open: values.admissions_open === "true",
        admissions_opens_on: orNull(values.admissions_opens_on),
        admissions_closes_on: orNull(values.admissions_closes_on),
        contact_phone: orNull(values.contact_phone),
        contact_email: orNull(values.contact_email),
        contact_address: orNull(values.contact_address),
      },
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidatePath("/admin/website");
  revalidatePath("/school");
  return await finish(result.kind, status, detail, values);
}

/** Office: move one inquiry along and/or save its note. */
export async function updateInquiry(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const id = field(form, "inquiry_id");
  const statusValue = field(form, "status");
  const note = field(form, "office_note");
  const values = { inquiry_id: id, status: statusValue, office_note: note };
  if (!UUID_RE.test(id) || !(INQUIRY_STATUSES as readonly string[]).includes(statusValue)) {
    return { error: (await getServerT())("website.err.generic"), values };
  }
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = await client.PATCH("/api/v1/website/inquiries/{inquiry_id}", {
      params: { path: { inquiry_id: id } },
      body: {
        status: statusValue as InquiryStatus,
        office_note: orNull(note),
        clear_note: !note.trim(),
      },
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidatePath("/admin/website");
  return await finish(result.kind, status, detail, values);
}

/**
 * Public admission inquiry: no account. The school comes from the host /
 * slug exactly like the public page read; the visitor address is
 * forwarded (trusted-secret header) so the API rate limit is per parent,
 * not per web server. The honeypot field rides along untouched.
 */
export async function submitInquiry(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  const t = await getServerT();
  const values = {
    parent_name: field(form, "parent_name").trim(),
    phone: field(form, "phone").trim(),
    child_class: field(form, "child_class").trim(),
    message: field(form, "message").trim(),
    consent: field(form, "consent"),
  };
  if (!values.parent_name) return { fields: { parent_name: t("website.err.parentName") }, values };
  if (!values.phone) return { fields: { phone: t("website.err.phone") }, values };
  if (!values.child_class) return { fields: { child_class: t("website.err.childClass") }, values };
  if (values.consent !== "true") return { fields: { consent: t("website.err.consent") }, values };
  const apiUrl = process.env.API_URL;
  if (!isApiMode() || !apiUrl || (await isPlatformRequest()) || (await isForwardedAction())) {
    return { error: t("website.err.unavailable"), values };
  }
  const school = field(form, "school").trim();
  const selection = await currentTenantSelection();
  const headers = schoolHeaders(
    selection.kind === "host" || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(school) ? selection : school,
    await currentClientIp(),
  );
  if (!headers) return { error: t("website.err.unavailable"), values };
  try {
    const client = createApiClient(apiUrl, headers);
    const res = await client.POST("/api/v1/website/public/inquiries", {
      body: {
        parent_name: values.parent_name,
        phone: values.phone,
        child_class: values.child_class,
        message: orNull(values.message),
        consent: true,
        website_url: field(form, "website_url"),
      },
      cache: "no-store",
      signal: writeSignal(),
    });
    if (res.data) return { done: true, values: { ...values, message: "" } };
    return await finish("invalid", res.response.status, errorDetail(res.error), values);
  } catch {
    return { error: t("website.err.lost"), values };
  }
}
