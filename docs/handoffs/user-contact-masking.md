# User contact masking (next slice, local)

Audit gap after student masking: `users.view` without `users.manage` received
every login's email + phone whole from `GET /users` and `GET /users/{id}`.

- Backend: masked email (`d***@example.com`) + phone (last 3) for view-only
  callers; `users.manage` and own record stay whole. Manage-guarded write
  paths unchanged. No migration.
- Frontend: quiet masked note on user detail for view-only non-self
  (EN/Roman/Urdu, i18n 4193/4193).
- Security: only list/get exposed contact details; both masked; search is
  client-side over masked values for view-only callers.
- QA: test_roles 15 passed (new masking test), web unit + tsc, e2e spec 78,
  screenshots `~/workspace/AR-LMS-v2-screenshots/user-contact-masking/`.
- Status: local develop merge only; push/deploy on owner go-ahead.
