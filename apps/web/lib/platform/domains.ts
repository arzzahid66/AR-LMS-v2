// Pure domain rules for the Super Admin console (Settings → Domains and the
// per-school Domains card). The platform API stays the real check; these
// helpers only shape what the console shows and which buttons it offers, so
// they are unit-tested without a server.
import type { MessageKey } from "@/messages/en";

export type DomainKind = "platform_subdomain" | "custom";
export type DomainStatus = "pending" | "verified" | "active" | "disabled";
export type DeploymentStatus = "not_configured" | "dns_pending" | "hosting_pending" | "ssl_pending" | "live" | "attention";
export type SslStatus = "not_configured" | "pending" | "active" | "attention";

export const DEPLOYMENT_STATUSES: readonly DeploymentStatus[] = [
  "not_configured",
  "dns_pending",
  "hosting_pending",
  "ssl_pending",
  "live",
  "attention",
];
export const SSL_STATUSES: readonly SslStatus[] = ["not_configured", "pending", "active", "attention"];

export type SchoolDomainView = {
  id: string;
  host: string;
  kind: DomainKind;
  status: DomainStatus;
  is_primary: boolean;
  verified_at: string | null;
  activated_at: string | null;
  verification_expires_at: string | null;
  last_checked_at: string | null;
  verification_error: string | null;
  url: string;
};

export type DnsRecordView = { type: string; name: string; value: string; purpose: string };

export type VerificationView = {
  token: string;
  txt_name: string;
  txt_value: string;
  expires_at: string;
  records: DnsRecordView[];
  notes: string[];
};

export type DomainListView = {
  items: SchoolDomainView[];
  base_domain: string | null;
  base_domain_configured: boolean;
  platform_subdomain_host: string | null;
  custom_domains_enabled: boolean;
};

export type DomainSettingsView = {
  base_domain: string | null;
  subdomain_pattern: string;
  custom_domains_enabled: boolean;
  hosting_provider: string | null;
  web_host: string | null;
  api_host: string | null;
  admin_host: string | null;
  deployment_status: DeploymentStatus;
  ssl_status: SslStatus;
  deployment_notes: string | null;
  ssl_notes: string | null;
  env_school_base_domain: string;
  env_platform_host: string | null;
  effective_base_domain: string | null;
  base_domain_source: "settings" | "env" | "none";
  example_school_host: string | null;
  wildcard_host: string | null;
  guidance: string[];
  backfilled_domains: number;
  updated_at: string | null;
};

/** Values the settings form edits (strings, as typed). */
export type DomainSettingsForm = {
  base_domain: string;
  subdomain_pattern: string;
  custom_domains_enabled: boolean;
  hosting_provider: string;
  web_host: string;
  api_host: string;
  admin_host: string;
  deployment_status: DeploymentStatus;
  ssl_status: SslStatus;
  deployment_notes: string;
  ssl_notes: string;
};

export const normalizeHostInput = (raw: string): string => raw.trim().toLowerCase().replace(/\.$/, "");

/** A plain full hostname: labels of letters/numbers/dashes, at least one dot, no scheme/port/path/IP. */
export function isPlainHostname(raw: string): boolean {
  const host = normalizeHostInput(raw);
  if (!host || host.length > 253 || !host.includes(".")) return false;
  if (/[\s/:@_\\*?#[\]]/.test(host) || host.includes("..")) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return false; // IP address, not a domain
  const labels = host.split(".");
  if (labels.length < 2 || /^\d+$/.test(labels[labels.length - 1])) return false;
  return labels.every((label) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
}

/** Subdomain pattern rule, mirroring the API: one {slug} label, {base} last, plain labels else. */
export function isValidPattern(raw: string): boolean {
  const labels = raw.trim().toLowerCase().split(".");
  return (
    labels.length >= 2 &&
    labels.length <= 5 &&
    labels[labels.length - 1] === "{base}" &&
    labels.filter((label) => label === "{slug}").length === 1 &&
    labels.every((label) => label === "{slug}" || label === "{base}" || /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  );
}

/** Live example under the pattern field: fatimaschool + fslms.com → fatimaschool.fslms.com. */
export function exampleSchoolHost(pattern: string, baseDomain: string, slug = "fatimaschool"): string | null {
  const base = normalizeHostInput(baseDomain);
  if (!isPlainHostname(base) || !isValidPattern(pattern)) return null;
  return pattern.trim().toLowerCase().replace("{slug}", slug).replace("{base}", base);
}

export function wildcardHost(pattern: string, baseDomain: string): string | null {
  const example = exampleSchoolHost(pattern, baseDomain, "*");
  return example;
}

/** True when saving needs the base-domain confirmation (set, change or clear). */
export function baseDomainChanged(saved: string | null, next: string): boolean {
  return (saved ?? "") !== normalizeHostInput(next);
}

export type DomainActionKey = "verify" | "activate" | "deactivate" | "primary" | "remove" | "regenerate";

/**
 * Which buttons one domain row offers. Mirrors the API state machine:
 * only active routes; pending custom verifies/regenerates/removes; verified
 * activates; disabled re-activates (verified custom or platform) or removes
 * (custom only — platform subdomains are disabled, never removed, so the
 * pattern fallback cannot resurrect them); primary only for active non-primary.
 */
export function domainActions(domain: Pick<SchoolDomainView, "kind" | "status" | "is_primary" | "verified_at">): DomainActionKey[] {
  const actions: DomainActionKey[] = [];
  if (domain.kind === "custom" && domain.status === "pending") actions.push("verify", "regenerate");
  if (domain.status === "verified") actions.push("activate", "deactivate");
  if (domain.status === "active") {
    if (!domain.is_primary) actions.push("primary");
    actions.push("deactivate");
  }
  if (domain.status === "disabled" && (domain.kind === "platform_subdomain" || domain.verified_at)) actions.push("activate");
  if (domain.kind === "custom" && domain.status !== "active") actions.push("remove");
  if (domain.kind === "custom" && domain.status === "active") actions.push("remove");
  return actions;
}

/** Actions that stop/undo routing or destroy proof need an explicit confirmation first. */
export const CONFIRM_ACTIONS: ReadonlySet<DomainActionKey> = new Set(["activate", "deactivate", "primary", "remove", "regenerate"]);

export function domainStatusKey(status: DomainStatus): MessageKey {
  return `domains.state.${status}` as MessageKey;
}

export function verifyFailureKey(error: string | null | undefined): MessageKey {
  switch (error) {
    case "txt_not_found":
    case "txt_mismatch":
    case "dns_unavailable":
    case "token_expired":
      return `domains.verifyFail.${error}` as MessageKey;
    default:
      return "domains.verifyFail.generic";
  }
}

/** Sort for display: primary first, then platform subdomain, then custom by host. */
export function sortDomains(items: readonly SchoolDomainView[]): SchoolDomainView[] {
  return [...items].sort((a, b) => {
    if (a.is_primary !== b.is_primary) return a.is_primary ? -1 : 1;
    if (a.kind !== b.kind) return a.kind === "platform_subdomain" ? -1 : 1;
    return a.host.localeCompare(b.host);
  });
}

/** Replace one domain in a list (after verify/activate/…), or drop it when removed. */
export function patchDomain(items: readonly SchoolDomainView[], next: SchoolDomainView | null, removedId?: string): SchoolDomainView[] {
  const kept = items.filter((item) => item.id !== (removedId ?? next?.id));
  return sortDomains(next ? [...kept, next] : kept);
}
