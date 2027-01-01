# PWA circle icon + full school name (`fix/pwa-circle-icon-full-name`)

Owner 2027-01-01 (voice): Fatima test app installed on phone shows a square
box icon and label only "Fatima"; wants circle icon + full school name, live.

## Frontend/backend (lead)
- Root cause name: `pwaShortName()` cut the label to 12 chars ("Fatima");
  manifest `name` already full. Now `short_name`, `applicationName` and iOS
  title are the full tenant name; short-name helper + test deleted.
- Root cause icon: maskable icon only at 512 and the raw uploaded logo was
  listed as an any-size icon (no safe-zone padding), so launchers could pick
  a square. Now maskable PNGs at 192+512 in school and neutral manifests,
  raw logo not listed; API `icon_png` logo inner 78% -> 62% so a round crop
  never cuts the logo. iOS apple-touch-icon 180 unchanged.
- Note: launcher shape is the phone's setting; maskable enables the circle
  crop. Already-installed app keeps old icon/label until reinstall.
- Verified: web unit full pass, tsc/eslint touched clean, new manifest guard
  test 3/3, API logo icon test 1 passed. Circle preview:
  `docs/handoffs/screenshots/pwa-circle-icon/circle-icon-preview-360.png`
- Next: QA/security/UI-UX review, merge develop, snapshot-push (with the
  pending local slices), live manifest verify.
