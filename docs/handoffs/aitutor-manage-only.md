# AI tutor manage-only role + 4-role live test (2027-01-02)

- Fix: GET /aitutor/usage + GET /aitutor/settings allow aitutor.view OR aitutor.manage (was view only; menu/page already admitted either, so manage-only custom role hit 403). PATCH settings stays manage-only. Regression test matrix in test_aitutor.py.
- Easy UX: switch failure now says switch not saved/tap again (EN/Roman/Urdu), not parent ask wording; subject-less usage row is null from API and translated in UI (No subject / Koi mazmoon nahi / Urdu).
- 5-agent: backend done, frontend/UIUX audit (2 should-fix, both fixed), PWA PASS, security PASS, QA live 4 roles PASS.
- QA live read-only: admin/accountant/teacher1/parent1 login + key pages 200 with Fatima data; cross-role blocked; no mutations. Client interactivity/PWA install/push not tested (needs real phone).
- Tests: API aitutor 4 + guards/openapi 22 (scratch PG), web aitutor+i18n 27, tsc clean, ruff clean.
