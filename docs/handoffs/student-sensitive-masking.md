# Student sensitive fields masking

Owner YES 2026-12-31: student dob, Form-B, blood group, religion, emergency
name/phone and family home address must not show unmasked to staff who do not
need them, following the guardian/staff CNIC/phone masking precedent.

## Backend
- Rule (existing permission model, nothing invented): full values only with
  `students.manage` in the student's branch; `students.view`-only staff get
  dob hidden, Form-B masked to last digit, blood group/religion `***`,
  emergency name first letter + `***`, emergency phone masked to last 3,
  family address hidden. Enforced in the API (`_detail`, `search_families`),
  not only the UI. Medical notes were already hidden the same way.
- A masked value sent back on update is rejected 422 (staff precedent), so
  stars can never overwrite the real record.
- No migration: read-path masking only.

## Frontend
- Student detail now lists Form-B, blood group, religion, emergency contact
  and home address (masked or whole, exactly as the API sends them) plus a
  quiet masked note for view-only staff. EN/Roman/Urdu keys, i18n 4192/4192.
- Edit form stays manage-only, so no masked value can be pre-filled.

## Security review
- Only two read paths ever exposed these fields (`_detail`, family search);
  both masked. List, id-cards, fees, certificates, parent views do not carry
  them (grepped). Search never matches on them. Audit log already redacts
  them (0070, verified live on Neon: version 0070, 0 old copies, RLS forced).
- Branch rule mirrors guardian masking: manage in another branch = masked/404.

## QA
- API: students + fee-challan-push + isolation 36 passed (isolated PG,
  dummy data); masking assertions inside `test_view_only_roles_get_masked_pii`.
- Web unit 90 files/697, tsc clean (spec 70 helper rename fix), i18n clean.
- e2e spec 77: principal whole, teacher masked + note, no Form-B pattern,
  360 no side scroll; screenshots in
  `~/workspace/AR-LMS-v2-screenshots/student-sensitive-masking/`.
- Unverified: real-device rendering.
