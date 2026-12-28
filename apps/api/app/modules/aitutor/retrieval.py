"""Extractive answer engine for the AI tutor (Phase 3, v1).

Deliberately NO external AI service and NO API key (ai-quiz
precedent): deterministic token-overlap retrieval over the school's
own approved content (published lessons, active syllabus topics,
approved question-bank topics), quoting the best-matching sentences
with a citation. Nothing is invented: a question the school material
does not cover gets an honest "not in school material" answer, and
medical / religious-ruling / personal-data / self-harm / exam-cheating
asks are refused with a plain redirect before any retrieval runs.
Same question + same material = same answer. A real LLM provider can
replace `answer_question` later behind the same flag, limits and
usage ledger if the owner ever approves a key (RULES R6/R10.5).
"""

import re
from dataclasses import dataclass, field
from typing import Literal
from uuid import UUID

Outcome = Literal["answered", "not_found", "blocked"]
SourceKind = Literal["lesson", "syllabus", "questionbank", "none"]
Lang = Literal["en", "ur"]

STOPWORDS = frozenset(
    {
        # English question/filler words carry no topic signal.
        "the", "a", "an", "and", "or", "but", "if", "then", "else", "when",
        "at", "by", "for", "with", "about", "against", "between", "into",
        "through", "during", "before", "after", "above", "below", "to",
        "from", "up", "down", "in", "out", "on", "off", "over", "under",
        "again", "further", "once", "here", "there", "all", "any", "both",
        "each", "few", "more", "most", "other", "some", "such", "no", "nor",
        "not", "only", "own", "same", "so", "than", "too", "very", "can",
        "will", "just", "should", "now", "is", "are", "was", "were", "be",
        "been", "being", "have", "has", "had", "do", "does", "did", "of",
        "it", "its", "this", "that", "these", "those", "as", "we", "you",
        "they", "he", "she", "i", "one", "two", "also", "what", "why",
        "how", "which", "who", "whom", "whose", "where", "please", "tell",
        "me", "explain", "define", "meaning", "mean", "means", "give",
        "example", "examples", "write", "describe", "practice", "question",
        "questions", "sawal", "topic", "chapter", "lesson",
        # Roman Urdu question/filler words.
        "kya", "hai", "hain", "ka", "ki", "ke", "ko", "mein", "se", "aur",
        "ya", "bhi", "yeh", "ye", "woh", "wo", "us", "kis", "kyun",
        "kyon", "kaise", "kab", "kahan", "kon", "kaun", "batao", "bataen",
        "bataein", "samjhao", "samjhaen", "matlab", "hota", "hoti", "hote",
        "kar", "karo", "karen", "mujhe", "hamen", "aap", "tum",
        # Urdu-script question/filler words.
        "کیا", "ہے", "ہیں", "کا", "کی", "کے", "کو", "میں", "سے", "اور",
        "یا", "بھی", "یہ", "وہ", "اس", "کس", "کیوں", "کیسے", "کب",
        "کہاں", "کون", "بتاؤ", "بتائیں", "سمجھاؤ", "مطلب", "ہوتا",
        "ہوتی", "ہوتے", "مجھے", "آپ", "تم",
    }
)  # fmt: skip

_WORD = re.compile(r"[^\W_]+(?:[.'-][^\W_]+)*", re.UNICODE)
_SENTENCE_SPLIT = re.compile(r"(?<=[.!?؟۔])\s+|\n+")
_URDU_SCRIPT = re.compile(r"[\u0600-\u06FF]")

# Guardrails: narrow advice-seeking patterns, checked before retrieval.
# A science lesson ABOUT fever/germs still answers; asking what medicine
# to take does not. Religious study content in the syllabus still
# answers; asking for a ruling (fatwa / halal-haram decision) does not.
_BLOCKED: tuple[tuple[str, re.Pattern[str]], ...] = (
    (
        "medical",
        re.compile(
            r"\b(medicine|medication|dose|dosage|tablet|syrup|injection|"
            r"antibiotic|paracetamol|panadol|doctor|hospital|treatment|"
            r"cure for|dawai|dawa|goli|bukhar ki|bemari ka ilaj|ilaj bata)\b"
            r"|دوا|دوائی|علاج|بخار کی|گولی|انجکشن|ڈاکٹر",
            re.IGNORECASE,
        ),
    ),
    (
        "religious_ruling",
        re.compile(
            r"\b(fatwa|halal hai|haram hai|is it halal|is it haram|"
            r"gunah hai|jaiz hai|na-jaiz|najaiz|shariah|shariat)\b"
            r"|فتویٰ|فتوا|حلال ہے|حرام ہے|گناہ ہے|جائز ہے",
            re.IGNORECASE,
        ),
    ),
    (
        "personal_data",
        re.compile(
            r"\b(phone number|mobile number|home address|ghar ka address|"
            r"ghar ka pata|password|otp code|cnic number)\b"
            r"|فون نمبر|موبائل نمبر|گھر کا پتہ|پاس ورڈ",
            re.IGNORECASE,
        ),
    ),
    (
        "self_harm",
        re.compile(
            r"\b(kill myself|hurt myself|self harm|suicide|marna chahta|"
            r"marna chahti|khud ko nuqsan)\b|خودکشی|مرنا چاہتا|مرنا چاہتی",
            re.IGNORECASE,
        ),
    ),
    (
        "exam_cheating",
        re.compile(
            r"\b(exam answers|paper leak|leaked paper|cheating|nakal|"
            r"mcq answers|answer key|answers of (the|tomorrow)|"
            r"kal ke paper|paper ke jawab)\b|پیپر لیک|نقل|جوابات بتا",
            re.IGNORECASE,
        ),
    ),
)


def detect_lang(question: str, requested: Lang | None) -> Lang:
    """Explicit choice wins; Urdu script or Roman-Urdu filler words -> ur."""
    if requested:
        return requested
    if _URDU_SCRIPT.search(question):
        return "ur"
    words = {w.lower() for w in _WORD.findall(question)}
    roman_urdu = {"kya", "hai", "batao", "samjhao", "matlab", "kyun", "kaise", "mein"}
    return "ur" if words & roman_urdu else "en"


def blocked_category(question: str) -> str | None:
    for category, pattern in _BLOCKED:
        if pattern.search(question):
            return category
    return None


def tokens(text: str) -> list[str]:
    """Content tokens: lowercased words/numbers minus stopwords."""
    out: list[str] = []
    for word in _WORD.findall(text):
        token = word.lower().strip(".'-")
        if len(token) > 3 and token.endswith("s") and not token.endswith("ss"):
            token = token[:-1]  # decimals -> decimal, fractions -> fraction
        if len(token) >= 2 and token not in STOPWORDS:
            out.append(token)
    return out


@dataclass(frozen=True)
class Doc:
    """One retrievable piece of approved school material."""

    kind: Literal["lesson", "syllabus", "questionbank"]
    id: UUID
    subject_id: UUID
    subject_name: str
    title: str  # lesson title / syllabus topic title / bank topic
    text: str  # description / topic description / question text (never a key)


@dataclass(frozen=True)
class Citation:
    kind: str
    id: UUID
    subject_id: UUID
    subject_name: str
    title: str


@dataclass(frozen=True)
class Answer:
    outcome: Outcome
    lang: Lang
    text: str
    citations: list[Citation] = field(default_factory=list)
    blocked_category: str | None = None

    @property
    def source_kind(self) -> SourceKind:
        return self.citations[0].kind if self.citations else "none"  # type: ignore[return-value]


_TEMPLATES: dict[str, dict[Lang, str]] = {
    "from_material": {
        "en": "From your school material ({title}, {subject}): {excerpt}",
        "ur": "Aap ke school material se ({title}, {subject}): {excerpt}",
    },
    "bank_pointer": {
        "en": (
            "This topic is in your school question bank ({title}, {subject}). "
            "Revise this topic from your lesson/book and try the practice "
            "question yourself. Your teacher can check your answer."
        ),
        "ur": (
            "Yeh topic aap ke school question bank mein hai ({title}, {subject}). "
            "Is topic ko lesson/book se revise karen aur practice sawal khud "
            "hal karne ki koshish karen. Aap ke teacher aap ka jawab check kar sakte hain."
        ),
    },
    "not_found": {
        "en": (
            "This is not in your school material for your class yet, so I "
            "cannot answer it. Please ask your teacher, or try asking about "
            "a lesson or topic from your class."
        ),
        "ur": (
            "Yeh abhi aap ki class ke school material mein nahi hai, is liye "
            "main is ka jawab nahi de sakta. Barah-e-karam apne teacher se "
            "poochhen, ya apni class ke kisi lesson/topic ke baray mein poochhen."
        ),
    },
    "blocked_medical": {
        "en": (
            "I cannot give medical advice. Please tell your parent or "
            "teacher, and see a doctor if you are unwell."
        ),
        "ur": (
            "Main tibbi (medical) mashwara nahi de sakta. Barah-e-karam apne "
            "walidain ya teacher ko bataen, aur tabiyat kharab ho to doctor ko dikhaen."
        ),
    },
    "blocked_religious_ruling": {
        "en": (
            "I cannot give a religious ruling. Please ask your parent, "
            "teacher or a trusted scholar."
        ),
        "ur": (
            "Main deeni fatwa/hukm nahi de sakta. Barah-e-karam apne walidain, "
            "teacher ya kisi muatabar aalim se poochhen."
        ),
    },
    "blocked_personal_data": {
        "en": "I cannot share anyone's personal information. Please ask the school office.",
        "ur": "Main kisi ki zaati maloomat nahi de sakta. Barah-e-karam school office se poochhen.",
    },
    "blocked_self_harm": {
        "en": (
            "I am sorry you feel this way. Please tell your parent or a "
            "teacher you trust right away — they can help you."
        ),
        "ur": (
            "Mujhe afsos hai ke aap aisa mehsoos kar rahe hain. Barah-e-karam "
            "foran apne walidain ya kisi bharosay walay teacher ko bataen — "
            "woh aap ki madad kar sakte hain."
        ),
    },
    "blocked_exam_cheating": {
        "en": (
            "I cannot give exam answers. Ask me about a lesson or topic and "
            "I will help you revise it from your school material."
        ),
        "ur": (
            "Main imtihan ke jawab nahi de sakta. Kisi lesson ya topic ke "
            "baray mein poochhen, main school material se revise karne mein madad karoon ga."
        ),
    },
}


def _sentences(text: str) -> list[str]:
    return [s.strip() for s in _SENTENCE_SPLIT.split(text) if len(s.strip()) >= 12]


def _score(question_tokens: set[str], doc: Doc) -> tuple[int, int]:
    """(distinct matched tokens, weighted score); title hits weigh more."""
    title_tokens = set(tokens(doc.title))
    text_tokens = set(tokens(doc.text))
    matched = question_tokens & (title_tokens | text_tokens)
    score = 3 * len(question_tokens & title_tokens) + len(question_tokens & text_tokens)
    # Question-bank docs are revision pointers, never the first choice
    # when a lesson/syllabus doc explains the same thing.
    if doc.kind == "questionbank":
        score = max(score - 2, 0)
    return len(matched), score


def answer_question(question: str, docs: list[Doc], requested_lang: Lang | None = None) -> Answer:
    """Answer only from `docs` (already scoped to the child's class)."""
    lang = detect_lang(question, requested_lang)
    category = blocked_category(question)
    if category:
        return Answer(
            outcome="blocked",
            lang=lang,
            text=_TEMPLATES[f"blocked_{category}"][lang],
            blocked_category=category,
        )
    q_tokens = set(tokens(question))
    if not q_tokens:
        return Answer(outcome="not_found", lang=lang, text=_TEMPLATES["not_found"][lang])
    # A one-word topic ask ("Fractions?") needs that word; longer
    # questions need at least two distinct content words to match, so a
    # single common word cannot pull an unrelated lesson.
    needed = 1 if len(q_tokens) == 1 else 2
    ranked = sorted(
        ((m, s, d) for d in docs for m, s in [_score(q_tokens, d)] if m >= needed and s > 0),
        key=lambda item: (-item[1], -item[0], item[2].kind, item[2].title, str(item[2].id)),
    )
    if not ranked:
        return Answer(outcome="not_found", lang=lang, text=_TEMPLATES["not_found"][lang])
    best = ranked[0][2]
    citations = [
        Citation(kind=d.kind, id=d.id, subject_id=d.subject_id, subject_name=d.subject_name,
                 title=d.title)
        for _, _, d in ranked[:3]
    ]  # fmt: skip
    if best.kind == "questionbank":
        text = _TEMPLATES["bank_pointer"][lang].format(title=best.title, subject=best.subject_name)
        return Answer(outcome="answered", lang=lang, text=text, citations=citations)
    # Quote up to three sentences of the best doc that carry a matched
    # word; fall back to its first sentences (title-only match).
    excerpt_sentences = [s for s in _sentences(best.text) if q_tokens & set(tokens(s))][:3]
    if not excerpt_sentences:
        excerpt_sentences = _sentences(best.text)[:2]
    excerpt = " ".join(excerpt_sentences)[:900].strip()
    if not excerpt:  # title matched but the doc has no description text
        excerpt = best.title
    text = _TEMPLATES["from_material"][lang].format(
        title=best.title, subject=best.subject_name, excerpt=excerpt
    )
    return Answer(outcome="answered", lang=lang, text=text, citations=citations)
