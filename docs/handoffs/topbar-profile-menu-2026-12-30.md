# Top-bar profile menu — language + sign out in dropdown, no sidebar help box

Owner ask (2026-12-30): language switcher must not sit written-out in the
top bar; language + sign out belong in the top-right profile dropdown
(human behaviour). Then: remove the left-sidebar bottom "Need help?" box
completely; language change + sign out only in the profile dropdown;
audit other UI for human-behaviour placement.

## What changed
- New `apps/web/components/profile-menu.tsx`: avatar pill (initials + name
  on desktop, chevron) opening a dropdown with user/school header,
  Language section (full-width segmented English | Roman Urdu | اردو),
  and Sign out. Used by the school/Super Admin shell (`shell-nav.tsx`)
  and the parent header (`app-shell.tsx`, gradient variant).
- Top bar now: menu, search, bell, profile. No language pill, no sign-out
  text in the bar, desktop or phone.
- Left sidebar bottom footer removed completely (user card, "Need help?"
  box, sign out) on desktop, tablet rail and phone drawer. Parent desktop
  sidebar footer (title/user/help/sign out) removed too.
- Parent More page duplicate sign out removed (dropdown carries it).
- `LanguageSwitcher` gained a `menu` variant: full width, full labels.

## Placement audit (kept, with reason)
- Login + school-not-found language switcher: needed before sign-in.
- Settings help rail: contextual numbered guidance beside the form it
  explains, not a generic box; kept.
- `/home` landing + change-password standalone pages: no shell/profile
  menu there, top-right sign out is the human spot; kept.

## Tests
- Web unit 656 passed, tsc + eslint clean on touched files.
- e2e responsive + shell updated: clean bar assertions, dropdown carries
  language (3 options, fits 360) + sign out, no footer/help anywhere,
  sign-out flow through the dropdown.
- Screenshots desktop 1440 + mobile 360 in
  `~/workspace/AR-LMS-v2-screenshots/topbar-profile-menu/`.

## Push
Includes the pending final-polish commit a24a031 (PWA short name).
Snapshot push to GitHub AR-LMS-v2 `develop`; source AR-LMS/`main` untouched.
