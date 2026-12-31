# Handoff: Urdu alert leading + mapped refusal wording

- **Branch:** local `develop` in clone `~/workspace/AR-LMS-v2-alerts-home` (push pending — coordinator pushes; not pushed/deployed here).
- **Status:** frontend ☑ · qa ☑ (self) · owner ☐. Backend N/A (no API change).

## Kaam A — UI polish

- Root cause: `html[lang="ur"] [role="alert"] { line-height: 2.1 }` sat **before** the sized-text utilities (`html[lang="ur"] .text-sm { 1.85 }`) at equal specificity, so it silently lost and multi-line Nastaleeq refusals rendered squeezed at 1.85. Rule moved after them, raised to **2.3**, screen-only, Urdu-only. Guard test in `lib/i18n.test.ts` pins the CSS order + value.
- Roman `sch.err.usernameTaken`: "Dusra muntakhib karen" → "Koi aur username likhen". Sarif consistency: `sch.users.maskedNote` "users … manage" → "sarfeen … sambhal" (singular Sarif / plural Sarfeen already consistent elsewhere). No keys added/removed; EN/Urdu unchanged.
- Screenshot `screenshots/server-error-i18n/05-urdu-error-alert-360.png` (mock, dummy): computed line-height 32.2px at 14px font (= 2.3), overflow X 0.

## Kaam B — audit and chosen slice

Candidates: (1) unmapped API refusals plain/generic in Urdu/Roman; (2) client first-HTML English flash; (3) Roman Username/Email labels. Chosen **(1)**: (2) needs a locale-context refactor across 229 client `getT()` calls (concurrent-SSR leakage risk if done with module state) — too risky for this slice; (3) Username/Email are commonly understood loanwords and the field label itself says Username. Audit: 250 API detail literals, ~50 unmapped-ish; picked the actionable school-facing ones whose generic/plain fallback hides what to do.

- 19 detail→key mappings across fee-desk, online-fees, onlineexams, questionbank, chat, leave, staff-leave, students, lms/live error tables; 14 new keys EN/Roman/Urdu (i18n 4216/4216 both, parity test green). `lib/refusal-mapping.test.ts` pins every detail to a specific (non-generic) key with real Urdu + Roman wording.
- Chat root causes found while verifying: actions discarded the API detail (`void errorDetail(...)`), so every 409 read "conversation is blocked" — detail now plumbed into `chatErrorKey(status, detail)`; `ParticipantsManager` discarded add/remove action state (`[, addAction, …]`), so member refusals never rendered in any language — alert now rendered.
- Not mapped (residuals): platform slug/host/domain/plan refusals (console stays English by design), logo/photo-too-large, upload cut-off/too-long, import row details, masked-field names stay generic by design.

## Verification

- Isolated throwaway PG16 :55499 (migrate 0071 + seed, API :8049, web prod :3249, dummy/seed data; chat flag+module switched on in the throwaway DB only; Neon/`.env` untouched; torn down).
- Journey: admin creates chat with one parent, removes office, removes last parent → specific refusal in Urdu (desktop) and Roman (360); Roman username-taken shows the new wording (360). Overflow X 0 all. Screenshots `screenshots/refusal-mapping/01–03`, viewed.
- Tests: web unit **94 files / 735 passed** (715 + 1 CSS guard + 19 mapping), `tsc --noEmit` clean, eslint on touched files clean, prod build clean. AI-fix review: root cause (mapping + detail plumbing + discarded state), not named-message patches; blast radius = error wording only, no auth/permission/money/flag logic; Fatima pilot and online-fees proof decision untouched.
