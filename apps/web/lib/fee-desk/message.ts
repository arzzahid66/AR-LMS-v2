import "server-only";
import { feeErrorKey } from "@/lib/fee-desk/errors";
import type { SResult } from "@/lib/school/api";
import { writeProblemKey } from "@/lib/school/write";
import { detailOrPlain } from "@/lib/i18n";
import { getServerLocale, getServerT } from "@/lib/i18n-server";

/** The API's refusal as a sentence a person can read. */
export async function feeMessage(r: Exclude<SResult<unknown>, { kind: "ok" }>): Promise<string> {
  const t = await getServerT();
  if (r.kind === "unavailable") return t("sch.err.unavailable");
  if (r.kind === "not_found") return t("sch.err.notFound");
  const key = feeErrorKey(r.detail);
  if (key) return t(key);
  if (r.kind === "forbidden") return t("sch.err.forbidden");
  return detailOrPlain(t, await getServerLocale(), "sch.err.rejected", "sch.err.rejectedPlain", r.detail);
}

/** For a write: with no answer we cannot say it did not happen. */
export async function writeMessage(r: Exclude<SResult<unknown>, { kind: "ok" }>): Promise<string> {
  return r.kind === "unavailable" ? (await getServerT())(writeProblemKey(r, "fd.err.noAnswer")) : await feeMessage(r);
}
