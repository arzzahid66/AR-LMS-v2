# No-cookie requests follow the school default_locale everywhere

- Root cause: root layout used tenant default_locale for html lang/dir + LocaleProvider, but getServerLocale()/getServerT() were cookie-only, so server headings, login title and action refusals stayed English inside an Urdu shell.
- Fix: getServerLocale owns the rule — cookie present (tampered -> English) wins; no cookie + school portal -> school default_locale; platform console and no-school screen stay English. Layout simplified to the same call. Guard test pins default_locale + cookie precedence.
- Pipeline: frontend/pwa-mobile+UI-UX/security/QA coordinator-run; tenant lookup is request-scoped/cached, no cross-school leak, platform excluded.
- Verified throwaway stack (PG :55631, API :8063, web prod :3263, dummy al-noor default_locale=ur): no-cookie login first HTML lang=ur dir=rtl, English Sign in/Username 0, desktop+360 overflow 0, login journey Urdu throughout. Web unit 95/775, tsc clean, prod build clean. Screenshots tenant-default-locale/01-03.
- Residuals: confirm/alert dialogs still cookie-locale in browser handlers; online-fees proof decision; real-device unverified.
