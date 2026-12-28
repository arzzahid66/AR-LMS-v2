"""Rule-based draft-question generator (Phase 3 AI quiz generator).

Deliberately NO external AI service and NO API key: deterministic
templates over the teacher's own lesson/topic text, so a school pays
nothing per question and no lesson text ever leaves the server. It
only drafts what the source text itself states (definitions, cloze
blanks, true/false from sentences, short questions with the source
sentence as the model answer) and every draft still needs teacher
review before it can enter the question bank. Same input always
gives the same drafts (seeded shuffle), which keeps tests and
teacher expectations stable. A real LLM provider can replace
`generate_drafts` later behind the same flag and review flow.
"""

import hashlib
import random
import re
from dataclasses import dataclass, field

STOPWORDS = {
    "the",
    "a",
    "an",
    "and",
    "or",
    "but",
    "if",
    "then",
    "else",
    "when",
    "at",
    "by",
    "for",
    "with",
    "about",
    "against",
    "between",
    "into",
    "through",
    "during",
    "before",
    "after",
    "above",
    "below",
    "to",
    "from",
    "up",
    "down",
    "in",
    "out",
    "on",
    "off",
    "over",
    "under",
    "again",
    "further",
    "once",
    "here",
    "there",
    "all",
    "any",
    "both",
    "each",
    "few",
    "more",
    "most",
    "other",
    "some",
    "such",
    "no",
    "nor",
    "not",
    "only",
    "own",
    "same",
    "so",
    "than",
    "too",
    "very",
    "can",
    "will",
    "just",
    "should",
    "now",
    "is",
    "are",
    "was",
    "were",
    "be",
    "been",
    "being",
    "have",
    "has",
    "had",
    "do",
    "does",
    "did",
    "of",
    "it",
    "its",
    "this",
    "that",
    "these",
    "those",
    "as",
    "we",
    "you",
    "they",
    "he",
    "she",
    "i",
    "one",
    "two",
    "also",
    "called",
    "known",
}

_SENTENCE_SPLIT = re.compile(r"(?<=[.!?؟۔])\s+|\n+")
_WORD = re.compile(r"[A-Za-z][A-Za-z'-]{2,}|\d+(?:\.\d+)?")
_DEF = re.compile(
    r"^(?P<term>[A-Z][\w' -]{1,60}?|[\w' -]{2,60}?)\s+"
    r"(?:is|are|means|refers to|is called|is known as)\s+(?P<rest>.{8,300})$",
    re.IGNORECASE,
)


@dataclass
class Draft:
    qtype: str  # mcq / true_false / short
    text: str
    options: list[dict[str, str]] = field(default_factory=list)
    correct_option: str | None = None
    model_answer: str | None = None
    source_sentence: str = ""
    urdu: bool = False


def _is_urdu(text: str) -> bool:
    letters = [c for c in text if c.isalpha()]
    if not letters:
        return False
    urdu = sum(1 for c in letters if "؀" <= c <= "ۿ")
    return urdu / len(letters) > 0.5


def sentences(source: str) -> list[str]:
    """Clean, de-duplicated source sentences worth drafting from."""
    out: list[str] = []
    seen: set[str] = set()
    for raw in _SENTENCE_SPLIT.split(source):
        s = re.sub(r"\s+", " ", raw).strip(" \t-*•#")
        words = s.split()
        if not 5 <= len(words) <= 45 or len(s) < 25:
            continue
        key = s.casefold()
        if key in seen:
            continue
        seen.add(key)
        out.append(s.rstrip(".") + ".")
    return out


def _key_terms(sentence: str) -> list[str]:
    """Candidate blank-out terms: numbers first, then long content words."""
    terms: list[str] = []
    for m in _WORD.finditer(sentence):
        w = m.group(0)
        if w[0].isdigit():
            terms.append(w)
        elif len(w) >= 6 and w.casefold() not in STOPWORDS:
            terms.append(w)
    # Longest first, stable order, no case-insensitive repeats.
    seen: set[str] = set()
    ranked = sorted(terms, key=len, reverse=True)
    out = []
    for t in ranked:
        if t.casefold() not in seen:
            seen.add(t.casefold())
            out.append(t)
    return out


def _options(
    correct: str, distractors: list[str], rng: random.Random
) -> list[dict[str, str]] | None:
    pool: list[str] = []
    for d in distractors:
        if d.casefold() != correct.casefold() and d.casefold() not in {p.casefold() for p in pool}:
            pool.append(d)
    if len(pool) < 2:  # an MCQ with <3 options teaches guessing
        return None
    picks = pool[:3]
    values = picks + [correct]
    rng.shuffle(values)
    return [{"key": chr(65 + i), "text": v} for i, v in enumerate(values)]


def _correct_key(options: list[dict[str, str]], correct: str) -> str:
    return next(o["key"] for o in options if o["text"] == correct)


def generate_drafts(source: str, topic: str, count: int, qtypes: list[str]) -> list[Draft]:
    """Draft up to `count` questions from `source`, round-robin by type."""
    sents = sentences(source)
    if not sents:
        return []
    urdu = _is_urdu(source)
    seed = int(hashlib.sha256(f"{topic}\n{source}".encode()).hexdigest()[:8], 16)
    rng = random.Random(seed)  # noqa: S311 - deterministic shuffle, not security

    all_terms: list[str] = []
    for s in sents:
        all_terms.extend(_key_terms(s))
    definitions: list[tuple[str, str, str]] = []  # term, rest, sentence
    for s in sents:
        m = _DEF.match(s.rstrip("."))
        if m and not urdu:
            term = m.group("term").strip(" ,")
            if 1 <= len(term.split()) <= 6:
                definitions.append((term, m.group("rest").strip(), s))
    def_rests = [r for _, r, _ in definitions]

    by_type: dict[str, list[Draft]] = {"mcq": [], "true_false": [], "short": []}

    # MCQ 1: definition questions ("What is X?" -> the source's own words).
    for term, rest, sent in definitions:
        opts = _options(rest, [r for r in def_rests if r != rest], rng)
        if opts:
            by_type["mcq"].append(
                Draft(
                    "mcq", f"What is {term}?", opts, _correct_key(opts, rest), source_sentence=sent
                )
            )
    # MCQ 2: cloze (blank the key term; distractors from other sentences).
    for sent in sents:
        terms = _key_terms(sent)
        if not terms:
            continue
        term = terms[0]
        blanked = re.sub(rf"\b{re.escape(term)}\b", "______", sent, count=1)
        if blanked == sent:
            continue
        opts = _options(term, [t for t in all_terms if t not in terms], rng)
        if opts:
            by_type["mcq"].append(
                Draft(
                    "mcq",
                    f"Fill in the blank: {blanked}" if not urdu else blanked,
                    opts,
                    _correct_key(opts, term),
                    source_sentence=sent,
                    urdu=urdu,
                )
            )

    # True/false: the sentence itself (true), and a term-swapped twin
    # (false) when another sentence offers a different key term.
    for i, sent in enumerate(sents):
        by_type["true_false"].append(
            Draft("true_false", sent, correct_option="true", source_sentence=sent, urdu=urdu)
        )
        terms = _key_terms(sent)
        others = [t for t in all_terms if terms and t.casefold() != terms[0].casefold()]
        if terms and others:
            swapped = re.sub(rf"\b{re.escape(terms[0])}\b", others[i % len(others)], sent, count=1)
            if swapped != sent:
                by_type["true_false"].append(
                    Draft(
                        "true_false",
                        swapped,
                        correct_option="false",
                        source_sentence=sent,
                        urdu=urdu,
                    )
                )

    # Short: ask about the key term; model answer is the source sentence.
    for sent in sents:
        terms = _key_terms(sent)
        if urdu:
            by_type["short"].append(
                Draft(
                    "short", f"{topic}: {sent}", model_answer=sent, source_sentence=sent, urdu=True
                )
            )
        elif terms:
            by_type["short"].append(
                Draft(
                    "short",
                    f"According to the lesson, what does the text say about {terms[0]}?",
                    model_answer=sent,
                    source_sentence=sent,
                )
            )

    # Round-robin across requested types, no repeated question text.
    out: list[Draft] = []
    seen_text: set[str] = set()
    queues = {t: list(by_type.get(t, [])) for t in qtypes}
    while len(out) < count and any(queues.values()):
        for t in qtypes:
            if len(out) >= count:
                break
            while queues[t]:
                d = queues[t].pop(0)
                if d.text.casefold() not in seen_text:
                    seen_text.add(d.text.casefold())
                    out.append(d)
                    break
    return out
