import type { MessageKey } from "@/messages/en";

// Contextual help for the Settings pages: three plain next-step lines per
// section, shown in the desktop help rail (below the form on phones).
// Pure data so a test can prove every section has copy in en/roman/ur.

export type SettingsSection = "index" | "branding" | "users" | "roles" | "branches" | "sessions";

export const SETTINGS_HELP: Record<SettingsSection, readonly [MessageKey, MessageKey, MessageKey]> = {
  index: ["sch.help.index.1", "sch.help.index.2", "sch.help.index.3"],
  branding: ["sch.help.branding.1", "sch.help.branding.2", "sch.help.branding.3"],
  users: ["sch.help.users.1", "sch.help.users.2", "sch.help.users.3"],
  roles: ["sch.help.roles.1", "sch.help.roles.2", "sch.help.roles.3"],
  branches: ["sch.help.branches.1", "sch.help.branches.2", "sch.help.branches.3"],
  sessions: ["sch.help.sessions.1", "sch.help.sessions.2", "sch.help.sessions.3"],
};
