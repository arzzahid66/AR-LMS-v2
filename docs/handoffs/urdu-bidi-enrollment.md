# Handoff: Urdu bidi spacing on student detail enrollment line

- **Branch:** local `develop` in clone `~/workspace/AR-LMS-v2-urdu-fix`. Local only: NOT pushed (coordinator pushes); Neon/`.env`/secrets untouched.
- **Goal:** the enrollment line never renders "Grade 5 - ARoll 1" in an RTL (Urdu) page.
- **Status:** frontend ☑ · qa ☑ (unit + isolated render) · owner ☐

## Frontend + QA (2026-12-31)

- Root cause: `student-detail-page.tsx` put `ms-2` (margin-inline-start) on the roll span. In an RTL page that is margin-right; when the roll label is LTR text ("Roll 1") the gap lands after it, so it sits hard against the section. A logical margin cannot separate two runs of opposite direction.
- Fix: new `EnrollmentLine` in `components/students/bits.tsx` (same pattern as the existing `Joined` there and diary's class-section line): class-section and roll label each `bdi`-isolated, joined by a literal `" · "` separator, no margin. `student-detail-page.tsx` renders it with the translated roll label. Works for Urdu ("رول 1"), English and Roman labels, and Urdu class names.
- Similar-pattern check: this was the only class-section + trailing inline `ms-*` span. Diary/my-classes already use `bdi` + separator; exams office/teacher trailing spans are block-level. Nothing else changed.
- Tests: new `components/students/bits.test.ts` (3 tests: separator + isolation + no `ms-`, Urdu label, no-roll). Full web unit **91 files / 700 passed**; full `eslint .` clean; `tsc` clean excluding `e2e`/`e2e-api` — full `tsc --noEmit` fails on a pre-existing HEAD error (`setStaffProfileFlag` undefined, `e2e-api/70-push-alerts-coverage-api.spec.ts:466,514`, untouched by this slice).
- Screenshots `docs/handoffs/screenshots/urdu-bidi-enrollment/` 01 desktop + 02 360px, viewed native: isolated RTL render of the exact component markup (Urdu and English roll variants), measured 11px gap between section and roll boxes in both, no side scroll at 360. Not a full-stack capture; real-device rendering unverified.
- Next: coordinator push. No migration, flag, API or message-key change (en/ur/roman keys unchanged).
