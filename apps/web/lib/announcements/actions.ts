"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { announcementBody, announcementErrorKey, announcementSchema } from "@/lib/announcements/rules";
import type { AuthFormState } from "@/lib/auth/form-state";
import { fieldErrors } from "@/lib/auth/schemas";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { UUID_RE, errorDetail, scall } from "@/lib/school/api";
import { writeSignal } from "@/lib/school/write";
import { isApiMode } from "@/lib/tenant";
import { getServerT } from "@/lib/i18n-server";

// Announcement writes (API mode). The API checks the module, the flag, the permission
// and the branch scope; these actions only shape the form and translate refusals.

async function guard() {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
}

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

/** scall, keeping the status and detail of a refusal. */
async function write<T>(run: Parameters<typeof scall<T>>[0]) {
  let status = 0;
  let detail = "";
  const result = await scall<T>(async (client) => {
    const res = await run(client);
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  return { ok: result.kind === "ok", status, detail };
}
// No answer or a server fault: the write may or may not have happened.
const lost = (status: number) => status === 0 || status >= 500;

function refresh() {
  revalidatePath("/admin/announcements");
  revalidatePath("/admin/my-announcements");
  revalidatePath("/teacher/announcements");
  revalidatePath("/parent/announcements");
  revalidatePath("/parent");
}

function formValues(form: FormData) {
  return {
    title: field(form, "title"),
    body: field(form, "body"),
    audience: field(form, "audience"),
    branch_id: field(form, "branch_id"),
    class_id: field(form, "class_id"),
    section_id: field(form, "section_id"),
    audience_role: field(form, "audience_role"),
    publish_mode: field(form, "publish_mode"),
    publish_at: field(form, "publish_at"),
  };
}

export async function createAnnouncement(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const values = formValues(form);
  const parsed = announcementSchema(t).safeParse(values);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  const r = await write((c) => c.POST("/api/v1/announcements", { body: announcementBody(parsed.data), signal: writeSignal() }));
  refresh();
  if (r.ok) redirect("/admin/announcements");
  return { error: t(lost(r.status) ? "ann.err.lost" : announcementErrorKey(r.status, r.detail)), values };
}

export async function updateAnnouncement(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const announcement_id = field(form, "announcement_id");
  const values = formValues(form);
  if (!UUID_RE.test(announcement_id)) return { error: t("ann.err.gone"), values };
  const parsed = announcementSchema(t).safeParse(values);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  const r = await write((c) =>
    c.PUT("/api/v1/announcements/{announcement_id}", {
      params: { path: { announcement_id } },
      body: announcementBody(parsed.data),
      signal: writeSignal(),
    }),
  );
  refresh();
  revalidatePath(`/admin/announcements/${announcement_id}`);
  if (r.ok) return { done: true, values };
  if (lost(r.status)) return { error: t("ann.err.lost"), values };
  return { error: t(r.status === 404 ? "ann.err.gone" : announcementErrorKey(r.status, r.detail)), values };
}

export async function deleteAnnouncement(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const announcement_id = field(form, "announcement_id");
  if (!UUID_RE.test(announcement_id)) return { error: t("ann.err.gone") };
  const r = await write((c) =>
    c.DELETE("/api/v1/announcements/{announcement_id}", { params: { path: { announcement_id } }, signal: writeSignal() }),
  );
  refresh();
  if (r.ok) redirect("/admin/announcements");
  if (lost(r.status)) return { error: t("ann.err.lost") };
  return { error: t(r.status === 404 ? "ann.err.gone" : announcementErrorKey(r.status, r.detail)) };
}
