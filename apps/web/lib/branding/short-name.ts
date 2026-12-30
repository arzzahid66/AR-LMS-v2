// Home-screen name for the installed PWA. A school's stored short_name can
// be its full name (platform onboarding used to default it to the name, and
// a school admin cannot edit it), which phones truncate mid-word under the
// icon. Derive a name that fits instead: whole words up to 12 characters
// (the length launchers show without cutting), hard-truncating only a
// single over-long first word. The full name stays in manifest `name`.
// Same rule as the API's default_short_name (platform/schools.py).

export const PWA_SHORT_NAME_MAX = 12;

export function pwaShortName(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "School";
  let short = "";
  for (const word of words) {
    const next = short ? `${short} ${word}` : word;
    if ([...next].length > PWA_SHORT_NAME_MAX) break;
    short = next;
  }
  return short || [...words[0]].slice(0, PWA_SHORT_NAME_MAX).join("");
}
