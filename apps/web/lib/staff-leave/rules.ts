// Staff leave requests: the API's refusals in plain words. Pure. The form rules and the window of
// days come from lib/leave/rules and the API (`earliest` / `latest`), same as student leave.
import type { MessageKey } from "@/messages/en";

/** A refused new request of one's own. */
export function staffAskErrorKey(status: number, detail: string): MessageKey {
  if (status === 429) return "lv.err.dayLimit";
  if (status === 403) return "lv.err.off";
  if (status === 404) return "sch.err.notFound";
  if (detail.includes("overlap")) return "slv.err.overlap";
  if (detail.includes("too many requests are waiting")) return "lv.err.waiting";
  if (detail.includes("cannot be asked")) return "slv.err.cannot";
  if (detail.startsWith("choose days")) return "lv.err.range";
  if (detail.includes("last day is before the first")) return "lv.err.dateOrder";
  if (detail.includes("days at a time")) return "lv.err.leaveTooLong";
  return "sch.err.generic";
}

/** A refused decision. `reload`: what is on the screen is no longer true. */
export function staffDecideError(status: number, detail: string): { key: MessageKey; reload: boolean } {
  if (status === 403) return detail.includes("your own") ? { key: "slv.own", reload: true } : { key: "sch.err.forbidden", reload: true };
  if (status === 404) return { key: "lv.err.gone", reload: true };
  if (detail.includes("changed by someone else")) return { key: "lv.err.stale", reload: true };
  if (detail.includes("withdrew")) return { key: "slv.err.withdrawn", reload: true };
  if (detail.includes("last day has passed")) return { key: "lv.err.passed", reload: true };
  if (detail.includes("not active")) return { key: "slv.err.inactive", reload: true };
  if (detail.includes("overlap")) return { key: "slv.err.schoolOverlap", reload: false };
  return { key: "sch.err.generic", reload: false };
}

/** Decide buttons show only when the API allows it, never on one's own request, and not after a stale answer. */
export const decideOpen = (item: { can_decide: boolean; own_request: boolean }, stale: boolean | undefined) =>
  item.can_decide && !item.own_request && !stale;
