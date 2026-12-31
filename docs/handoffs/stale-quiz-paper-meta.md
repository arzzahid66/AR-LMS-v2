# Stale quiz/paper detail pages cannot restore old title/window

- Audit: quiz PATCH and paper PATCH full-replaced title/instructions/duration/window blind; a page loaded before another save restored old details. Composition/question guards already existed.
- Fix: required `expected_fields` (loaded details) compared under the existing quiz/paper row locks after scope/state checks; mismatch 409 reload message, nothing written; missing 422. Hidden loaded-fields in both edit forms; actions refuse missing/unreadable; paper save revalidates only on success so repeat stale Save keeps refusing. Refusal wording reuses translated qb/oe changed keys (EN/Roman/Urdu); final-paper detail now maps to paperFinal.
- Pipeline: backend/frontend/pwa-mobile+UI-UX/security/QA — coordinator-run (child agents blocked on execution-risk check, work done directly): scope 404/403 precede compare, no oracle, expected never stored.
- Verified throwaway PG :55631 (0071+seed, flags/modules on throwaway only, Neon/.env untouched): backend onlineexams+questionbank+openapi 22 passed; web unit 95/775; tsc clean; prod build clean; browser journey create paper -> rename in page A -> stale Save in page B refused in Urdu, 360 overflow 0. Screenshots stale-quiz-paper-meta/01-04.
- Residuals: question single-row edits, plan modules platform console, online-fees proof decision, real-device push/rendering unverified.
