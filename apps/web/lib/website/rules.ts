import type { components } from "@fss/api-client";
import type { MessageKey } from "@/messages/en";

// School website pure rules: permissions, inquiry statuses, refusal wording.
// The public page shows only the school's own branding and office text;
// the inquiry inbox holds parent phone numbers, so office only.

export type WebsiteSettings = components["schemas"]["WebsiteSettingsOut"];
export type PublicPage = components["schemas"]["PublicPageOut"];
export type Inquiry = components["schemas"]["InquiryOut"];
export type Inbox = components["schemas"]["InboxOut"];
export type InquiryStatus = Inquiry["status"];

export const INQUIRY_STATUSES: readonly InquiryStatus[] = ["new", "contacted", "converted", "rejected"];

export const canViewWebsite = (permissions: readonly string[]) => permissions.includes("website.view");
export const canManageWebsite = (permissions: readonly string[]) => permissions.includes("website.manage");

export const STATUS_KEYS: Record<InquiryStatus, MessageKey> = {
  new: "website.status.new",
  contacted: "website.status.contacted",
  converted: "website.status.converted",
  rejected: "website.status.rejected",
};

/** Plain words for an API refusal (status + detail from the server). */
export function websiteErrorKey(status: number, detail: string): MessageKey {
  if (status === 429) return "website.err.tooMany";
  if (status === 409) return "website.err.closed";
  if (status === 403) return "website.err.noAccess";
  if (status === 404) return "website.err.notFound";
  if (status === 422 && detail.includes("phone")) return "website.err.phone";
  if (status === 422 && detail.includes("consent")) return "website.err.consent";
  if (status === 422) return "website.err.fields";
  return "website.err.generic";
}

/** Readable phone for display: 0300 1234567 / 041 1234567 / +92 348 7356993. */
export function formatPhone(phone: string): string {
  if (/^\+92\d{10}$/.test(phone)) return `+92 ${phone.slice(3, 6)} ${phone.slice(6)}`;
  if (/^03\d{9}$/.test(phone)) return `${phone.slice(0, 4)} ${phone.slice(4)}`;
  if (/^0\d{9}$/.test(phone)) return `${phone.slice(0, 3)} ${phone.slice(3)}`;
  return phone;
}

/** tel: link for a normalised phone (+ and digits only from the API). */
export function telHref(phone: string): string {
  return `tel:${phone.replace(/[^+0-9]/g, "")}`;
}
