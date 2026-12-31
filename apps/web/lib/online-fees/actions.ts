"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { AuthFormState } from "@/lib/auth/form-state";
import { onlineErrorKey, type OnlineMethod } from "@/lib/online-fees/rules";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { errorDetail, scall } from "@/lib/school/api";
import { writeSignal } from "@/lib/school/write";
import { isApiMode } from "@/lib/tenant";
import { getServerT } from "@/lib/i18n-server";

// Office online-fee writes (API mode). The API checks the module, the flag,
// permissions and branch scope; these actions only shape the form and
// translate refusals into plain words. Parent submission goes through the
// route handler instead (proof file can exceed the server-action body cap).

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

async function guard(): Promise<void> {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
}

async function finish(kind: string, status: number, detail: string, values?: Record<string, string>): Promise<AuthFormState> {
  const t = await getServerT();
  if (kind === "ok") return { done: true, values };
  if (status === 0 || status >= 500) return { error: t("of.err.lost"), values };
  return { error: t(onlineErrorKey(status, detail)), values };
}

/** Save one destination account (admin/principal only; API enforces). */
export async function saveOnlineAccount(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const method = field(form, "method") as OnlineMethod;
  const values = {
    method,
    account_title: field(form, "account_title").trim(),
    account_number: field(form, "account_number").trim(),
    bank_name: field(form, "bank_name").trim(),
    instructions: field(form, "instructions").trim(),
    is_enabled: field(form, "is_enabled"),
  };
  if (!values.account_title || values.account_number.length < 4 || (method === "bank" && !values.bank_name)) {
    return { error: (await getServerT())("of.err.account"), values };
  }
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = await client.PUT("/api/v1/fees/online/accounts/{method}", {
      params: { path: { method } },
      body: {
        account_title: values.account_title,
        account_number: values.account_number,
        bank_name: values.bank_name || null,
        instructions: values.instructions,
        is_enabled: values.is_enabled === "true",
      },
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidatePath("/admin/fees/online");
  return await finish(result.kind, status, detail, values);
}

async function decide(
  form: FormData,
  action: "verify" | "reject" | "reverse",
): Promise<AuthFormState> {
  await guard();
  const submission_id = field(form, "submission_id");
  const reason = field(form, "reason").trim();
  if (action !== "verify" && !reason) return { error: (await getServerT())("of.err.reason"), values: { submission_id, reason } };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res =
      action === "verify"
        ? await client.POST("/api/v1/fees/online/submissions/{submission_id}/verify", {
            params: { path: { submission_id } },
            signal: writeSignal(),
          })
        : action === "reject"
          ? await client.POST("/api/v1/fees/online/submissions/{submission_id}/reject", {
              params: { path: { submission_id } },
              body: { reason },
              signal: writeSignal(),
            })
          : await client.POST("/api/v1/fees/online/submissions/{submission_id}/reverse", {
              params: { path: { submission_id } },
              body: { reason },
              signal: writeSignal(),
            });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidatePath("/admin/fees/online");
  return await finish(result.kind, status, detail, { submission_id, reason });
}

export async function verifyOnlinePayment(prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  return decide(form, "verify");
}

export async function rejectOnlinePayment(prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  return decide(form, "reject");
}

export async function reverseOnlinePayment(prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  return decide(form, "reverse");
}
