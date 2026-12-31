"""Fee PDF wording, in the school's default language.

The challan and family-slip templates hard-coded English labels, so an
Urdu- or Roman-Urdu-default school (tenant_branding.default_locale,
0053) printed English challans while every screen and push message
was in the school's language. Same rule as push_text: the school
default is the signal available at print time. English is the
original template wording, unchanged; amounts, challan numbers and
dates keep Latin digits in every language (the web messages rule).
"""

from app.core.push_text import PushLocale, resolve_push_locale

# key -> locale -> label. English is the original wording, unchanged.
LABELS: dict[str, dict[PushLocale, str]] = {
    "challan_title": {"en": "Fee challan", "ur": "فیس چالان", "roman": "Fee challan"},
    "void": {
        "en": "VOID - DO NOT PAY",
        "ur": "منسوخ - ادائیگی نہ کریں",
        "roman": "Mansookh - adaigi na karen",
    },
    "reason": {"en": "Reason", "ur": "وجہ", "roman": "Wajah"},
    "nothing_month": {
        "en": "NOTHING TO PAY FOR THIS MONTH",
        "ur": "اس مہینے کچھ ادا نہیں کرنا",
        "roman": "Is mahine kuch ada nahi karna",
    },
    "nothing": {
        "en": "NOTHING TO PAY",
        "ur": "کچھ ادا نہیں کرنا",
        "roman": "Kuch ada nahi karna",
    },
    "paid_month": {
        "en": "THIS MONTH IS PAID",
        "ur": "اس مہینے کی فیس ادا ہو گئی ہے",
        "roman": "Is mahine ki fees ada ho gayi hai",
    },
    "paid": {"en": "PAID", "ur": "ادا شدہ", "roman": "Ada shuda"},
    "challan_no": {"en": "Challan no.", "ur": "چالان نمبر", "roman": "Challan no."},
    "student": {"en": "Student", "ur": "طالب علم", "roman": "Talib ilm"},
    "admission_no": {"en": "Admission no.", "ur": "داخلہ نمبر", "roman": "Dakhla no."},
    "class": {"en": "Class", "ur": "جماعت", "roman": "Jamaat"},
    "month": {"en": "Month", "ur": "مہینہ", "roman": "Mahina"},
    "issue_date": {
        "en": "Issue date",
        "ur": "جاری ہونے کی تاریخ",
        "roman": "Jaari hone ki tareekh",
    },
    "due_date": {"en": "Due date", "ur": "آخری تاریخ", "roman": "Aakhri tareekh"},
    "fee": {"en": "Fee", "ur": "فیس", "roman": "Fees"},
    "amount": {"en": "Amount", "ur": "رقم", "roman": "Raqam"},
    "discount": {"en": "Discount", "ur": "رعایت", "roman": "Riayat"},
    "month_total": {
        "en": "This month's total",
        "ur": "اس مہینے کی کل فیس",
        "roman": "Is mahine ki kul fees",
    },
    "paid_so_far": {"en": "Paid so far", "ur": "اب تک ادا شدہ", "roman": "Ab tak ada shuda"},
    "month_balance": {
        "en": "Balance of this month",
        "ur": "اس مہینے کا بقیہ",
        "roman": "Is mahine ka baqaya",
    },
    "previous_balance": {
        "en": "Previous balance (earlier months)",
        "ur": "پچھلا بقیہ (پہلے مہینے)",
        "roman": "Pichla baqaya (pehle mahine)",
    },
    "payable_now": {
        "en": "Total payable now",
        "ur": "اب کل واجب الادا",
        "roman": "Ab kul wajib-ul-ada",
    },
    "balances_as_of": {
        "en": "Balances as of {date}.",
        "ur": "بقیہ {date} تک کے مطابق ہے۔",
        "roman": "Baqaya {date} tak ke mutabiq hai.",
    },
    "bank_copy": {"en": "Bank copy", "ur": "بینک کاپی", "roman": "Bank copy"},
    "school_copy": {"en": "School copy", "ur": "اسکول کاپی", "roman": "School copy"},
    "parent_copy": {"en": "Parent copy", "ur": "والدین کاپی", "roman": "Walidain copy"},
    "received_by": {"en": "Received by", "ur": "وصول کرنے والا", "roman": "Wasool karne wala"},
    "signature_stamp": {
        "en": "Signature and stamp",
        "ur": "دستخط اور مہر",
        "roman": "Dastakhat aur mohar",
    },
    "family_title": {
        "en": "Family fee slip",
        "ur": "خاندان کی فیس پرچی",
        "roman": "Khandan ki fees parchi",
    },
    "family_note": {
        "en": "Unpaid challans as of {date}. This is a summary, not a challan:"
        " fees are received student by student.",
        "ur": "غیر ادا شدہ چالان {date} تک کے مطابق۔ یہ خلاصہ ہے، چالان نہیں:"
        " فیس ہر طالب علم کی الگ وصول ہوتی ہے۔",
        "roman": "Ghair ada shuda challan {date} tak ke mutabiq. Ye khulasa hai,"
        " challan nahi: fees har talib ilm ki alag wasool hoti hai.",
    },
    "left": {"en": "left", "ur": "اسکول چھوڑ دیا", "roman": "school chhor diya"},
    "challan": {"en": "Challan", "ur": "چالان", "roman": "Challan"},
    "paid_col": {"en": "Paid", "ur": "ادا شدہ", "roman": "Ada shuda"},
    "balance": {"en": "Balance", "ur": "بقیہ", "roman": "Baqaya"},
    "subtotal": {"en": "Subtotal", "ur": "جزوی کل", "roman": "Juzvi kul"},
    "nothing_due": {"en": "Nothing due.", "ur": "کچھ واجب نہیں۔", "roman": "Kuch wajib nahi."},
    "family_total": {"en": "Family total", "ur": "خاندان کا کل", "roman": "Khandan ka kul"},
}


def labels(locale: str | None) -> dict[str, str]:
    """Every template label in the school's default language."""
    chosen = resolve_push_locale(locale)
    return {key: text[chosen] for key, text in LABELS.items()}
