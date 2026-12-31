// The API masks contact details for view-only callers (last 3 digits kept,
// the rest stars: "****-****567"). A masked value is display-only: it must
// never become a tel: link, a copy target, or an edit-form value.

/** True when the API masked this contact value for a view-only caller. */
export function isMaskedContact(value: string | null | undefined): boolean {
  return !!value?.includes("*");
}
