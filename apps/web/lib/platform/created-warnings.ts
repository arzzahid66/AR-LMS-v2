// SchoolCreated.warnings (non-fatal onboarding problems, e.g. the
// school-code alias host already existed) travel through the server
// action's string-only `data` record as JSON, like citations_json.
// The warning text itself is shown plainly, exactly as the API sent it.
export function parseCreatedWarnings(raw: string | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((w): w is string => typeof w === "string" && w.trim().length > 0);
  } catch {
    return [];
  }
}
