/**
 * The demo school switcher on the login page is a dev/prototype helper: a real
 * school portal must never list other schools. Fail-closed: shown only when FSS_ENV=local;
 * hidden in production, staging, preview and when unset.
 */
export function showDemoSchoolSwitcher(env: Record<string, string | undefined> = process.env): boolean {
  return env.FSS_ENV === "local";
}
