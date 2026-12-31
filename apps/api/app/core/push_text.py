"""Push notification body text, in the school's default language.

Every sender used to hard-code an English body, so an Urdu- or
Roman-Urdu-default school (tenant_branding.default_locale, 0053) still
rang parents' and staff phones in English while every screen they
opened was in their language. The bodies stay generic on purpose
(no names, amounts, marks or message text — each sender's docstring
says why); only the language follows the school.

The recipient's own device choice (the web `fss_locale` cookie) is
not known to the worker, so the school default is the one signal
available — the same rule a no-cookie request follows on the web
(lib/i18n-server.ts). Attendance alerts carry a child's first name
and status, so their sentences live with that module
(modules/attendance/alerts.py MESSAGES); the generic bodies are here
so all three languages stay side by side and parity is testable.
"""

from typing import Literal

PushLocale = Literal["en", "ur", "roman"]


def resolve_push_locale(value: str | None) -> PushLocale:
    """Only "ur"/"roman" opt in; missing or unknown is English
    (mirrors the web resolveLocale and the 0053 check constraint)."""
    if value == "ur":
        return "ur"
    if value == "roman":
        return "roman"
    return "en"


# key -> locale -> body. English is the original wording, unchanged.
BODIES: dict[str, dict[PushLocale, str]] = {
    "announcement": {
        "en": "A new announcement has been posted. Open the app to see it.",
        "ur": "نیا اعلان لگا دیا گیا ہے۔ دیکھنے کے لیے ایپ کھولیں۔",
        "roman": "Naya elaan laga diya gaya hai. Dekhne ke liye app kholen.",
    },
    "leave_requested": {
        "en": "A new leave request has arrived. Open the app to see it.",
        "ur": "چھٹی کی نئی درخواست آئی ہے۔ دیکھنے کے لیے ایپ کھولیں۔",
        "roman": "Chhutti ki nayi darkhwast aayi hai. Dekhne ke liye app kholen.",
    },
    "leave_decided": {
        "en": "A leave request has been decided. Open the app to see it.",
        "ur": "چھٹی کی درخواست کا فیصلہ ہو گیا ہے۔ دیکھنے کے لیے ایپ کھولیں۔",
        "roman": "Chhutti ki darkhwast ka faisla ho gaya hai. Dekhne ke liye app kholen.",
    },
    "chat": {
        "en": "You have a new message.",
        "ur": "آپ کا نیا پیغام آیا ہے۔",
        "roman": "Aap ka naya paigham aaya hai.",
    },
    "diary": {
        "en": "New homework diary has been posted. Open the app to see it.",
        "ur": "نئی ہوم ورک ڈائری لگا دی گئی ہے۔ دیکھنے کے لیے ایپ کھولیں۔",
        "roman": "Nayi homework diary laga di gayi hai. Dekhne ke liye app kholen.",
    },
    "exams": {
        "en": "Exam results have been published. Open the app to see them.",
        "ur": "امتحان کے نتائج جاری کر دیے گئے ہیں۔ دیکھنے کے لیے ایپ کھولیں۔",
        "roman": "Imtihan ke nataij jaari kar diye gaye hain. Dekhne ke liye app kholen.",
    },
    "fees": {
        "en": "A new fee challan has been issued. Open the app to see it.",
        "ur": "نیا فیس چالان جاری کر دیا گیا ہے۔ دیکھنے کے لیے ایپ کھولیں۔",
        "roman": "Naya fee challan jaari kar diya gaya hai. Dekhne ke liye app kholen.",
    },
    "website_inquiry": {
        "en": "A new admission inquiry has arrived. Open the app to see it.",
        "ur": "داخلے کی نئی معلومات آئی ہے۔ دیکھنے کے لیے ایپ کھولیں۔",
        "roman": "Dakhle ki nayi maloomat aayi hai. Dekhne ke liye app kholen.",
    },
    "live_parent": {
        "en": "A live class starts soon. Open the app to join.",
        "ur": "لائیو کلاس جلد شروع ہونے والی ہے۔ شامل ہونے کے لیے ایپ کھولیں۔",
        "roman": "Live class jald shuru hone wali hai. Shamil hone ke liye app kholen.",
    },
    "live_teacher": {
        "en": "Your live class starts soon. Open the app to start it.",
        "ur": "آپ کی لائیو کلاس جلد شروع ہونے والی ہے۔ شروع کرنے کے لیے ایپ کھولیں۔",
        "roman": "Aap ki live class jald shuru hone wali hai. Shuru karne ke liye app kholen.",
    },
}


def body(key: str, locale: str | None) -> str:
    """The generic push body for `key` in the school's default language."""
    return BODIES[key][resolve_push_locale(locale)]
