// Display helpers for the staff profile (M2, flag `staff_profile`). Pure, so they are unit-tested.
// The API masks contact details for view-only callers; the UI must never offer an edit form
// pre-filled with masked values, or saving it would overwrite the real record with stars.

export type StaffProfileLike = {
  cnic: string | null;
  phone: string | null;
  email: string | null;
  user_id: string | null;
  username: string | null;
};

/** True when the API masked this profile (view without staff.manage in the person's branch). */
export function isMaskedProfile(p: StaffProfileLike): boolean {
  if ([p.cnic, p.phone, p.email].some((v) => v?.includes("*"))) return true;
  // A linked login always has a username; null beside a user_id means it was hidden.
  return p.user_id !== null && p.username === null;
}

/** "Grade 5 · A" style label for one class-teacher summary row. */
export function classTeacherLabel(row: { class_name: string; section_name: string }): string {
  return [row.class_name, row.section_name].filter(Boolean).join(" · ");
}
