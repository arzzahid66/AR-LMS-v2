import { z } from "zod";
import type { components } from "@fss/api-client";
import type { MessageKey } from "@/messages/en";

// Pure certificate rules (no Next.js imports): form schemas, request bodies,
// permission/menu gating and refusal wording. The API re-checks everything.

export type CertificateTemplate = components["schemas"]["CertificateTemplateOut"];
export type IssuedCertificate = components["schemas"]["IssuedCertificateOut"];
export type StudentPick = components["schemas"]["CertificateStudentPick"];
export type VerifyOut = components["schemas"]["CertificateVerifyOut"];
export type CertKind = IssuedCertificate["kind"];
export type CertOrientation = IssuedCertificate["orientation"];

export const CERT_KINDS: CertKind[] = ["character", "bonafide", "achievement", "leaving", "custom"];

export const kindKey = (kind: CertKind): MessageKey => `cert.kind.${kind}` as MessageKey;

export const canViewCertificates = (permissions: readonly string[]) => permissions.includes("certificates.view");
export const canManageCertificates = (permissions: readonly string[]) =>
  permissions.includes("certificates.manage");

/** Menu entry: office page for view/manage holders, else none. */
export function certificatesHref(permissions: readonly string[]): string | null {
  return canViewCertificates(permissions) || canManageCertificates(permissions) ? "/admin/certificates" : null;
}

const uuid = z.string().uuid();

export function templateSchema(t: (key: MessageKey) => string) {
  return z.object({
    name: z.string().trim().min(1, t("cert.err.name")).max(120),
    kind: z.enum(["character", "bonafide", "achievement", "leaving", "custom"]),
    title: z.string().trim().min(1, t("cert.err.title")).max(200),
    body: z.string().trim().min(1, t("cert.err.body")).max(4000),
    orientation: z.enum(["portrait", "landscape"]),
  });
}
export type TemplateForm = z.infer<ReturnType<typeof templateSchema>>;

export const templateBody = (form: TemplateForm) => ({ ...form });

export function issueSchema(t: (key: MessageKey) => string) {
  return z.object({
    template_id: uuid,
    student_id: uuid,
    reason: z.string().trim().max(500).default(""),
    issued_on: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, t("cert.err.date"))
      .or(z.literal(""))
      .default(""),
  });
}
export type IssueForm = z.infer<ReturnType<typeof issueSchema>>;

export const issueBody = (form: IssueForm) => ({
  template_id: form.template_id,
  student_id: form.student_id,
  reason: form.reason,
  issued_on: form.issued_on || null,
});

export function revokeSchema(t: (key: MessageKey) => string) {
  return z.object({ reason: z.string().trim().min(1, t("cert.err.revokeReason")).max(500) });
}

/** Plain words for an API refusal; the detail text is matched, never shown raw. */
export function certificatesErrorKey(status: number, detail: string): MessageKey {
  if (status === 409) return "cert.err.duplicateName";
  if (status === 404) return "cert.err.notFound";
  if (status === 403) return "cert.err.noAccess";
  if (status === 422 && detail.includes("unknown placeholder")) return "cert.err.placeholder";
  if (status === 422 && detail.includes("switched off")) return "cert.err.templateOff";
  if (status === 422 && detail.includes("inactive")) return "cert.err.studentInactive";
  if (status === 422 && detail.includes("future")) return "cert.err.futureDate";
  return "cert.err.generic";
}

/** The public verify link printed as the QR code, on the school's own host. */
export function verifyUrl(origin: string, code: string, schoolSlug?: string): string {
  const url = new URL("/verify/certificate", origin);
  url.searchParams.set("code", code);
  if (schoolSlug) url.searchParams.set("school", schoolSlug);
  return url.toString();
}

export const uuidParam = (value: string | undefined): string | undefined =>
  value && uuid.safeParse(value).success ? value : undefined;
