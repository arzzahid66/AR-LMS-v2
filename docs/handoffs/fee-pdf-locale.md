# Fee PDF templates in the school's default language

## Root cause
Challan/family-slip Jinja templates hard-coded English labels and
`pdf_render.month_name/day` hard-coded English month names; `_school()`
never read `tenant_branding.default_locale`. An Urdu/Roman-default
school printed English challans while screens and push were localized.

## Fix
- New `app/modules/fees/pdf_text.py`: every template label EN/Urdu/Roman,
  English wording byte-identical to the old templates; resolver reuses
  `push_text.resolve_push_locale` (unknown/missing -> English).
- `_school()` also selects `coalesce(b.default_locale,'en')`;
  `_pdf()` passes `t` + `locale`; `_make()` defaults both from
  `school.locale` so any caller renders localized.
- Templates use `t.*`; `month(locale)`/`day(locale)` filters (Urdu month
  names, Latin digits; Roman keeps English month names, web precedent).
- `base.html`: `lang`/`dir=rtl` for Urdu, logical text-align/float,
  taller Nastaleeq line-height. No migration/flag/permission change;
  online-fees proof permission untouched. Amounts/numbers unchanged.

## 5-agent verdicts
- Backend PASS: one extra column in the existing branding query, no new
  data in the PDF, labels are static strings (autoescape unchanged).
- Frontend PASS: no web change; print labels now match screen language.
- QA: unit parity/month test passed; dummy Urdu challan rendered to a
  real PDF (23,387 bytes) via WeasyPrint; endpoint DB test added
  (`test_pdf_labels_follow_the_school_default_language`) but NOT run
  here (no throwaway PG in this session) — unverified.
- Security PASS: locale only from the school's own branding row,
  allowlist-resolved; no guardian phone/CNIC added; bidi cleaning kept.
- UI/UX PASS with note: screenshots dummy data viewed; Urdu RTL flips
  cleanly, amounts stay Latin; browser screenshot font is a fallback
  (bundled Naskh loads in WeasyPrint), so exact print glyphs unverified.

## Screenshots
`docs/handoffs/screenshots/fee-pdf-locale/challan-{ur,roman,en}.png`

## Residuals
Certificate issue-date `strftime` English; fee head descriptions are
school-entered data, printed as entered; real-device/print unverified.
