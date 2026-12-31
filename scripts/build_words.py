#!/usr/bin/env python3
"""Build data/words.json + data/words.js for the IELTS vocab PWA.

Words are selected from the 3 core IELTS word books (IELTSluan_2, IELTS_3,
IELTS_2) of https://github.com/kajweb/dict and tiered by corpus frequency
(wordfreq zipf). The selected 800 entries are then enriched with senses and
example sentences merged from all 81 books in raw/books/ plus English-Chinese
sentence pairs from Tatoeba in raw/tatoeba/ (optional, skipped if missing).

Synonyms for the "近义辨析" quiz are curated from the dictionary thesaurus
groups and WordNet, then cross-checked against the 81 books: a synonym must
have its own entry with a matching POS and a meaningful Chinese gloss overlap
with the headword; it is stored in synInfo (word, phonetics, pos, cn, one
example) and the validated word list goes to syn.

Run with the env that has wordfreq (and optionally nltk + wordnet corpus):

    /opt/anaconda3/envs/ai-risk/bin/python scripts/build_words.py
"""

import bz2
import json
import math
import re
from collections import defaultdict
from pathlib import Path

from wordfreq import zipf_frequency

try:
    from nltk.corpus import wordnet as wn
except Exception:  # optional dependency
    wn = None

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "raw"
RAW_BOOKS = RAW / "books"
RAW_TATOEBA = RAW / "tatoeba"
OUT = ROOT / "data"
BOOKS = ["IELTSluan_2", "IELTS_3", "IELTS_2"]
MAX_EXAMPLES = 5
TOTAL = 2000
TIERS = {1: 800, 2: 700, 3: 500}
MAX_ZIPF = 4.8
MAX_FAMILY = 6
MAX_PHRASES = 5
MANUAL_FIXES = {
    "commitment": {"cn": "承诺；投入；承担义务"},
    "chase": {"us": "tʃeɪs"},
    "resume": {"us": "rɪˈzuːm; ˈrɛzjʊmeɪ"},
    "advent": {"us": "ˈædvent"},
    "incorporate": {"us": "ɪnˈkɔːrpəreɪt"},
    "tranquility": {"us": "træŋˈkwɪləti"},
}
POS_MAP = {
    "n": "n.",
    "v": "v.",
    "vt": "v.",
    "vi": "v.",
    "vt&vi": "v.",
    "adj": "adj.",
    "a": "adj.",
    "adv": "adv.",
    "ad": "adv.",
    "prep": "prep.",
    "conj": "conj.",
    "num": "num.",
    "pron": "pron.",
}
SKIP_POS = ("prep", "conj", "pron", "art", "num", "int", "aux")
SYN_MAX = 3
SYN_MIN_ZIPF = 2.8
SYN_MIN_OVERLAP = 4.5  # IDF-weighted shared CJK chars with the headword's senses
SYN_PICK_RATIO = 0.9
POS_TO_WN = {"n": "n", "v": "v", "adj": "a", "adv": "r"}
CJK_STOP = set(
    "的地得了一不之等使或与和把被让给对向从到于以为所其此这那哪什么怎吗呢"
    "吧啊呀哦嗯些种个件条次层各类般地"
)


def load_books():
    entries = {}
    for book in BOOKS:
        path = RAW / f"{book}.json"
        if not path.exists():
            continue
        for line in path.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            try:
                e = json.loads(line)
            except json.JSONDecodeError:
                continue
            w = (e.get("headWord") or "").strip()
            if not w:
                continue
            e["_book"] = book
            entries.setdefault(w.lower(), []).append(e)
    return entries


def load_all_books():
    """Load every available word book (raw/books/*.json), keyed by headword."""
    entries = {}
    files = sorted(RAW_BOOKS.glob("*.json"))
    if not files:
        files = [RAW / f"{b}.json" for b in BOOKS if (RAW / f"{b}.json").exists()]
    for path in files:
        for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
            if not line.strip():
                continue
            try:
                e = json.loads(line)
            except json.JSONDecodeError:
                continue
            w = (e.get("headWord") or "").strip().lower()
            if w:
                entries.setdefault(w, []).append(e)
    return entries


def load_tatoeba():
    """Return a token -> set[(en_lower, en, cn)] index from Tatoeba pairs."""
    eng_path = RAW_TATOEBA / "eng_sentences.tsv.bz2"
    cmn_path = RAW_TATOEBA / "cmn_sentences.tsv.bz2"
    links_path = RAW_TATOEBA / "links.tsv.bz2"
    if not (eng_path.exists() and cmn_path.exists() and links_path.exists()):
        return {}
    cmn = {}
    for line in bz2.open(cmn_path, "rt", encoding="utf-8"):
        p = line.rstrip("\n").split("\t")
        if len(p) >= 3 and p[2].strip():
            cmn[p[0]] = clean_cn(p[2])
    links = defaultdict(list)
    for line in bz2.open(links_path, "rt", encoding="utf-8"):
        p = line.rstrip("\n").split("\t")
        if len(p) == 2 and p[1] in cmn:
            links[p[0]].append(cmn[p[1]])
    index = defaultdict(set)
    for line in bz2.open(eng_path, "rt", encoding="utf-8"):
        p = line.rstrip("\n").split("\t", 2)
        if len(p) < 3:
            continue
        sid, en = p[0], p[2].strip()
        trs = links.get(sid)
        if not trs or len(en) < 20 or len(en) > 140:
            continue
        if len(en.split()) > 24:
            continue
        for cn in trs:
            if not (4 <= len(cn) <= 80):
                continue
            item = (en.lower(), en, cn)
            for tok in set(re.findall(r"[a-z][a-z'-]+", en.lower())):
                index[tok].add(item)
    return index


def norm_pos(raw):
    if not raw:
        return ""
    parts = []
    for p in re.split(r"[&/,]", raw.lower()):
        p = p.strip()
        if p in POS_MAP and POS_MAP[p] not in parts:
            parts.append(POS_MAP[p])
    return " / ".join(parts[:2])


def single_word(w):
    return bool(re.fullmatch(r"[a-z][a-z'-]{2,}", (w or "").strip().lower()))


def collect_synonyms(c, cn=""):
    groups = (c.get("syno") or {}).get("synos", [])
    cn_chars = {ch for ch in cn if ch not in "；;，,。 “”\"'()（）"}

    def overlap(g):
        tran = g.get("tran") or ""
        return sum(1 for ch in tran if ch in cn_chars)

    ordered = sorted(groups, key=lambda g: -overlap(g))
    out = []
    for g in ordered:
        for h in g.get("hwds", []):
            w = (h.get("w") or "").strip().lower()
            if single_word(w) and w not in out:
                out.append(w)
    return out


def verb_forms(word):
    forms = {word}
    if word.endswith("e"):
        forms.update({word + "d", word[:-1] + "ing", word + "s"})
    elif word.endswith("y") and len(word) > 2 and word[-2] not in "aeiou":
        forms.update({word[:-1] + "ies", word[:-1] + "ied", word + "ing", word + "s"})
    elif word.endswith(("s", "x", "z", "ch", "sh")):
        forms.update({word + "es", word + "ed", word + "ing"})
    else:
        forms.update({word + "s", word + "ed", word + "ing"})
    if (
        len(word) > 3
        and word[-1] not in "aeiouwxy"
        and word[-2] in "aeiou"
        and word[-3] not in "aeiou"
    ):
        forms.update({word + word[-1] + "ed", word + word[-1] + "ing"})
    forms.update({word + "ly", word + "er", word + "est", word + "ment", word + "ness"})
    return forms


def find_token(sentence, word):
    forms = sorted(verb_forms(word), key=len, reverse=True)
    for form in forms:
        m = re.search(r"\b" + re.escape(form) + r"\b", sentence, flags=re.IGNORECASE)
        if m:
            return m.group(0)
    return None


def pick_example(c, word):
    sents = (c.get("sentence") or {}).get("sentences", [])
    scored = []
    for s in sents:
        en = (s.get("sContent") or "").strip()
        cn = (s.get("sCn") or "").strip()
        if not en or not cn or len(en) < 20:
            continue
        token = find_token(en, word)
        if not token:
            continue
        n_tokens = len(
            re.findall(r"\b" + re.escape(word) + r"\b", en, flags=re.IGNORECASE)
        )
        score = 100
        if 35 <= len(en) <= 130:
            score += 20
        score -= abs(len(en) - 75) / 5
        score += min(len(re.findall(r"[A-Za-z']+", en)), 14) * 0.5
        if n_tokens == 1:
            score += 10
        scored.append((score, en, cn, token))
    if not scored:
        return None
    scored.sort(key=lambda x: -x[0])
    _, en, cn, token = scored[0]
    blank = re.sub(r"\b" + re.escape(token) + r"\b", "______", en, count=1)
    return {"en": en, "cn": cn, "blank": blank}


def clean_cn(text):
    t = re.sub(r"\s+", " ", (text or "").strip())
    t = t.replace('"', "").replace("“", "").replace("”", "")
    t = t.strip("；;，, ")
    return t


def score_sentence(en, cn, base):
    score = base
    L = len(en)
    if 35 <= L <= 130:
        score += 20
    score -= abs(L - 75) / 5
    score += min(len(re.findall(r"[A-Za-z']+", en)), 14) * 0.5
    if not (4 <= len(cn) <= 80):
        score -= 15
    if not re.search(r"[A-Za-z]{3,}.*[.!?]$", en):
        score -= 5
    if re.search(r"\s+[.,;:?!)]", en):
        score -= 10
    return score


def sent_key(en):
    return re.sub(r"[^a-z0-9]+", " ", (en or "").lower().replace("’", "'")).strip()


def collect_examples(word, primary, all_variants, tatoeba):
    """Primary example first, then up to MAX_EXAMPLES-1 more from all books/Tatoeba."""
    examples = [{"en": primary["en"], "cn": primary["cn"]}]
    seen = {sent_key(primary["en"])}

    dict_pool = []
    for e in all_variants:
        try:
            c = e["content"]["word"]["content"]
        except (KeyError, TypeError):
            continue
        for s in (c.get("sentence") or {}).get("sentences", []):
            en = (s.get("sContent") or "").strip()
            cn = clean_cn(s.get("sCn") or "")
            if not en or not cn or len(en) < 12 or len(en) > 180:
                continue
            key = sent_key(en)
            if key in seen or not find_token(en, word):
                continue
            seen.add(key)
            dict_pool.append((score_sentence(en, cn, 100), en, cn))
    dict_pool.sort(key=lambda x: (-x[0], len(x[1])))

    for _, en, cn in dict_pool:
        if len(examples) >= MAX_EXAMPLES:
            return examples
        examples.append({"en": en, "cn": cn})

    if len(examples) < MAX_EXAMPLES and tatoeba:
        seen_t = {sent_key(x["en"]) for x in examples}
        cand = set()
        for form in verb_forms(word):
            cand |= tatoeba.get(form, set())
        tat_pool = []
        for _, en, cn in cand:
            key = sent_key(en)
            if key in seen_t or not find_token(en, word):
                continue
            seen_t.add(key)
            tat_pool.append((score_sentence(en, cn, 70), en, cn))
        tat_pool.sort(key=lambda x: (-x[0], len(x[1])))
        for _, en, cn in tat_pool:
            if len(examples) >= MAX_EXAMPLES:
                break
            examples.append({"en": en, "cn": cn})
    return examples


def sense_segments(cn):
    parts = []
    for seg in re.split(r"[；;，,、/]", cn):
        seg = re.sub(r"[\s…·.。]+", "", seg)
        if seg:
            parts.append(seg)
    return parts


def collect_senses(primary_pos, primary_cn, primary_endef, all_variants):
    """Merge near-duplicate senses across books, ranked by frequency and POS variety."""
    entries = []
    psegs = set(sense_segments(primary_cn))
    entries.append(
        {
            "pos": primary_pos,
            "cn": primary_cn,
            "endef": primary_endef,
            "segs": psegs,
            "count": 1,
        }
    )

    def is_dup(segs, existing):
        if segs & existing:
            return True
        for a in existing:
            for b in segs:
                if len(a) >= 2 and len(b) >= 2 and (a in b or b in a):
                    return True
        return False

    def add(pos_raw, cn_raw, en_raw):
        cn = clean_cn(cn_raw)
        if not cn:
            return
        segs = set(sense_segments(cn))
        if not segs:
            return
        clean_endef = clean_cn(en_raw)
        for e in entries:
            same_endef = bool(
                clean_endef and e["endef"] and clean_endef.lower() == e["endef"].lower()
            )
            if is_dup(segs, e["segs"]) or same_endef:
                e["count"] += 1
                if not e["pos"]:
                    e["pos"] = norm_pos(pos_raw)
                if not e["endef"]:
                    e["endef"] = clean_endef
                return
        entries.append(
            {
                "pos": norm_pos(pos_raw),
                "cn": cn[:40],
                "endef": clean_cn(en_raw),
                "segs": segs,
                "count": 1,
            }
        )

    for e in all_variants:
        try:
            c = e["content"]["word"]["content"]
        except (KeyError, TypeError):
            continue
        for t in c.get("trans") or []:
            add(t.get("pos"), t.get("tranCn") or "", t.get("tranOther") or "")

    rest = sorted(
        entries[1:],
        key=lambda e: (-e["count"], 0 if e["pos"] != primary_pos else 1, len(e["cn"])),
    )
    out = [
        {"pos": entries[0]["pos"], "cn": entries[0]["cn"], "endef": entries[0]["endef"]}
    ]
    for e in rest:
        if len(out) >= 3:
            break
        out.append({"pos": e["pos"], "cn": e["cn"], "endef": e["endef"]})
    return out


def find_phone(variants, field):
    for e in variants:
        try:
            p = (e["content"]["word"]["content"].get(field) or "").strip()
        except (KeyError, TypeError):
            continue
        if p:
            return p
    return ""


def extract_phrases(variants, word, limit=MAX_PHRASES):
    """Collect collocations from dictionary phrase lists, preferring ones containing word."""
    seen = set()
    hit = []
    other = []
    re_word = re.compile(
        r"\b" + re.escape(word.lower()) + r"(?:s|es|ed|d|ing|ly|er|est)?\b"
    )
    for e in variants:
        try:
            c = e["content"]["word"]["content"]
        except (KeyError, TypeError):
            continue
        for p in (c.get("phrase") or {}).get("phrases", []):
            en = (p.get("pContent") or "").strip()
            cn = clean_cn(p.get("pCn") or "")
            if not en or not cn:
                continue
            key = en.lower()
            if key in seen:
                continue
            seen.add(key)
            item = {"en": en, "cn": cn}
            if re_word.search(en.lower()):
                hit.append(item)
            else:
                other.append(item)
    return (hit + other)[:limit]


def extract_family(variants, word, limit=MAX_FAMILY):
    """Collect word-family / derivative forms with POS and short Chinese gloss."""
    out = []
    seen = {word.lower()}
    for e in variants:
        try:
            c = e["content"]["word"]["content"]
        except (KeyError, TypeError):
            continue
        for rel in (c.get("relWord") or {}).get("rels", []):
            pos = norm_pos(rel.get("pos"))
            for item in rel.get("words", []):
                w = (item.get("hwd") or "").strip()
                if not single_word(w) or w.lower() in seen:
                    continue
                seen.add(w.lower())
                cn = clean_cn(item.get("tran") or "")
                if len(cn) > 22:
                    cn = cn.split("；")[0].split("，")[0].split(",")[0]
                out.append({"word": w, "pos": pos, "cn": cn})
                if len(out) >= limit:
                    return out
    return out


def build_entry(word, variants, all_variants=None, tatoeba=None, require_syn=True):
    all_variants = all_variants or variants
    best = None
    for e in sorted(
        variants,
        key=lambda e: (
            -len(
                (e["content"]["word"]["content"].get("sentence") or {}).get(
                    "sentences", []
                )
            ),
            -bool(e["content"]["word"]["content"].get("syno")),
            -bool(e["content"]["word"]["content"].get("remMethod")),
        ),
    ):
        c = e["content"]["word"]["content"]
        if not c.get("trans"):
            continue
        pos_raw = (c["trans"][0].get("pos") or "").strip()
        if any(p in pos_raw.lower() for p in SKIP_POS):
            continue
        if not (c.get("ukphone") or c.get("usphone")):
            continue
        ex = pick_example(c, word)
        if not ex:
            continue
        syns = [
            s
            for s in collect_synonyms(c, clean_cn(c["trans"][0].get("tranCn")))
            if s != word
        ]
        if not syns and require_syn:
            continue
        best = (e, c, ex, syns)
        if syns:
            break
    if not best:
        return None
    e, c, ex, syns = best
    trans = c.get("trans", [])
    primary = trans[0]
    pos = norm_pos(primary.get("pos"))
    cn = clean_cn(primary.get("tranCn"))
    if not cn:
        return None
    # a few words are mostly used in another POS; keep the short primary sense
    if len(cn) > 26:
        cn = cn.split("；")[0].split("，")[0].split(";")[0]
    endef = clean_cn(primary.get("tranOther"))
    phrases = []
    for p in (c.get("phrase") or {}).get("phrases", [])[:1]:
        if p.get("pContent") and p.get("pCn"):
            phrases.append(f"{p['pContent'].strip()} = {clean_cn(p['pCn'])}")
    all_phrases = extract_phrases(all_variants or variants, word)
    family = extract_family(all_variants or variants, word)
    mnemonic = ""
    rm = c.get("remMethod") or {}
    if isinstance(rm, dict) and rm.get("val"):
        mnemonic = re.sub(r"\s+", " ", rm["val"]).strip()[:80]
    books_hit = len({v["_book"] for v in variants})
    sentence_n = len((c.get("sentence") or {}).get("sentences", []))
    quality = (
        books_hit * 10
        + min(sentence_n, 4)
        + (3 if mnemonic else 0)
        + (2 if phrases else 0)
        + min(len(syns), 4) * 0.5
    )
    return {
        "word": word,
        "uk": (c.get("ukphone") or "").strip() or find_phone(all_variants, "ukphone"),
        "us": (c.get("usphone") or "").strip() or find_phone(all_variants, "usphone"),
        "pos": pos,
        "cn": cn,
        "endef": endef,
        "syn": syns[:3],
        "ex_en": ex["en"],
        "ex_cn": ex["cn"],
        "blank_en": ex["blank"],
        "phrase": phrases[0] if phrases else "",
        "phrases": all_phrases,
        "family": family,
        "mnemonic": mnemonic,
        "_quality": quality,
        "_zipf": zipf_frequency(word, "en"),
    }


def load_wordnet():
    if wn is None:
        return None
    try:
        wn.synsets("test")
        return wn
    except Exception:
        return None


def cjk_chars(text, stop=CJK_STOP):
    return {ch for ch in (text or "") if "\u4e00" <= ch <= "\u9fff" and ch not in stop}


def build_idf(words):
    """Inverse document frequency of CJK chars across the final word list."""
    df = defaultdict(int)
    for w in words:
        chars = cjk_chars(w["cn"])
        for s in w.get("senses") or []:
            chars |= cjk_chars(s.get("cn"))
        for ch in chars:
            df[ch] += 1
    n = max(len(words), 1)
    return {ch: math.log(n / c) for ch, c in df.items()}


def raw_pos_set(raw):
    out = set()
    for p in re.split(r"[&/,]", (raw or "").lower()):
        p = p.strip()
        if p in POS_MAP:
            out.add(POS_MAP[p].rstrip("."))
    return out


def norm_pos_set(text):
    return {
        p.strip().rstrip(".")
        for p in re.split(r"[/&,]", (text or "").lower())
        if p.strip()
    }


def synonym_sources(word, variants, wn_mod, head_pos):
    """Collect synonym candidates from dictionary thesaurus groups + WordNet."""
    cand = defaultdict(set)
    for e in variants:
        try:
            c = e["content"]["word"]["content"]
        except (KeyError, TypeError):
            continue
        for g in (c.get("syno") or {}).get("synos", []):
            for h in g.get("hwds", []):
                s = (h.get("w") or "").strip().lower()
                if s:
                    cand[s].add("dict")
    if wn_mod:
        for p in {POS_TO_WN[x] for x in head_pos if x in POS_TO_WN}:
            try:
                synsets = wn_mod.synsets(word, pos=p)
            except Exception:
                synsets = []
            for syn in synsets:
                for lemma in syn.lemmas():
                    name = lemma.name().lower()
                    if "_" not in name:
                        cand[name].add("wn")
    return cand


def pick_syn_entry(variants):
    for e in sorted(
        variants,
        key=lambda e: (
            -len(
                (e["content"]["word"]["content"].get("sentence") or {}).get(
                    "sentences", []
                )
            ),
            -bool(e["content"]["word"]["content"].get("syno")),
            -bool(e["content"]["word"]["content"].get("remMethod")),
        ),
    ):
        c = e["content"]["word"]["content"]
        if c.get("trans"):
            return e
    return None


def syn_example(c, word):
    ex = pick_example(c, word)
    if ex:
        return ex["en"], ex["cn"]
    for s in (c.get("sentence") or {}).get("sentences", []):
        en = (s.get("sContent") or "").strip()
        cn = clean_cn(s.get("sCn") or "")
        if en and cn and 12 <= len(en) <= 180:
            return en, cn
    return "", ""


def curate_synonyms(w, all_books, idf, wn_mod):
    """Validate synonyms against the headword's POS and Chinese senses."""
    word = w["word"]
    head_pos = norm_pos_set(w.get("pos"))
    head_chars = cjk_chars(w.get("cn"))
    for s in w.get("senses") or []:
        head_chars |= cjk_chars(s.get("cn"))
    sources_map = synonym_sources(word, all_books.get(word, []), wn_mod, head_pos)
    out = []
    for s, sources in sources_map.items():
        if not single_word(s) or s == word:
            continue
        z = zipf_frequency(s, "en")
        if z < SYN_MIN_ZIPF:
            continue
        entry = pick_syn_entry(all_books.get(s, []))
        if not entry:
            continue
        c = entry["content"]["word"]["content"]
        trans = c.get("trans") or []
        if not trans:
            continue
        primary = trans[0]
        cpos = raw_pos_set(primary.get("pos"))
        if not (cpos & head_pos):
            continue
        ccn_raw = clean_cn(primary.get("tranCn"))
        if not ccn_raw:
            continue
        overlap = sum(idf.get(ch, 0.0) for ch in (cjk_chars(ccn_raw) & head_chars))
        if overlap < SYN_MIN_OVERLAP:
            continue
        score = (1 if "dict" in sources else 0) + (1 if "wn" in sources else 0)
        score += min(overlap, 12) * 0.5 + min(z, 6) * 0.6
        ex_en, ex_cn = syn_example(c, s)
        if ex_en:
            score += 1.5
        ccn = ccn_raw
        if len(ccn) > 26:
            ccn = ccn.split("；")[0].split("，")[0].split(";")[0]
        variants = all_books.get(s, [])
        out.append(
            {
                "word": s,
                "uk": (c.get("ukphone") or "").strip()
                or find_phone(variants, "ukphone"),
                "us": (c.get("usphone") or "").strip()
                or find_phone(variants, "usphone"),
                "pos": norm_pos(primary.get("pos")),
                "cn": ccn,
                "ex_en": ex_en,
                "ex_cn": ex_cn,
                "_score": score,
                "_zipf": z,
            }
        )
    out.sort(key=lambda x: (-x["_score"], -x["_zipf"], x["word"]))
    out = out[:SYN_MAX]
    top = out[0]["_score"] if out else 0
    for i, x in enumerate(out):
        x["pick"] = i == 0 or x["_score"] >= top * SYN_PICK_RATIO
        x.pop("_score", None)
        x.pop("_zipf", None)
    return out


def apply_fixes(entry):
    fix = MANUAL_FIXES.get(entry.get("word", ""))
    if not fix:
        return
    for k, v in fix.items():
        entry[k] = v
        if k == "cn" and entry.get("senses"):
            entry["senses"][0]["cn"] = v


def main():
    raw = load_books()
    all_books = load_all_books()
    tatoeba = load_tatoeba()

    existing_path = OUT / "words.json"
    existing = []
    if existing_path.exists():
        try:
            existing = json.loads(existing_path.read_text(encoding="utf-8"))
        except Exception:
            existing = []
    existing = [w for w in existing if isinstance(w, dict) and w.get("word")]
    existing_words = {w["word"]: w for w in existing}

    # Enrich existing entries in place; keep original IDs, order and core fields.
    for w in existing:
        variants = all_books.get(w["word"]) or raw.get(w["word"], [])
        if not w.get("family"):
            w["family"] = extract_family(variants, w["word"])
        if not w.get("phrases"):
            w["phrases"] = extract_phrases(variants, w["word"])
        if not w.get("phrase") and w.get("phrases"):
            w["phrase"] = f"{w['phrases'][0]['en']} = {w['phrases'][0]['cn']}"
        apply_fixes(w)

    candidates = []
    seen_cn = {w.get("cn", "") for w in existing}
    for word, variants in raw.items():
        if not single_word(word) or word in existing_words:
            continue
        z = zipf_frequency(word, "en")
        if z == 0 or z > MAX_ZIPF:
            continue  # too basic for an "IELTS 生词" drill
        entry = build_entry(word, variants, all_books.get(word, []), require_syn=False)
        if not entry:
            continue
        key = entry["cn"]
        if key in seen_cn:
            continue  # avoid two quiz items with identical meaning options
        seen_cn.add(key)
        entry["_tier"] = 1 if z >= 4.05 else (2 if z >= 3.5 else 3)
        candidates.append(entry)

    buckets = {1: [], 2: [], 3: []}
    for c in candidates:
        buckets[c["_tier"]].append(c)

    existing_tier = defaultdict(int)
    for w in existing:
        existing_tier[w.get("diff", 1)] += 1
    need_total = max(0, TOTAL - len(existing))
    quotas = {
        t: max(0, min(TIERS[t] - existing_tier.get(t, 0), need_total))
        for t in (1, 2, 3)
    }
    # adjust quotas if tier totals don't line up exactly with need_total
    short = need_total - sum(quotas.values())
    if short > 0:
        for t in (2, 3, 1):
            quotas[t] += short
            break

    picked = []
    picked_set = set()
    for tier, quota in quotas.items():
        pool = buckets[tier]
        pool.sort(key=lambda c: (-c["_quality"], -c["_zipf"]))
        take = pool[:quota]
        if len(take) < quota:  # top up from other buckets if a bucket is short
            for t2 in (3, 2, 1):
                if len(take) >= quota:
                    break
                for c in buckets[t2]:
                    if c not in take and len(take) < quota:
                        take.append(c)
        for c in take:
            c["diff"] = tier
            picked.append(c)
            picked_set.add(c["word"])

    # global dedupe against existing + picked
    uniq = []
    seen_words = set(existing_words.keys())
    for c in picked:
        if c["word"] in seen_words:
            continue
        seen_words.add(c["word"])
        uniq.append(c)
    uniq.sort(key=lambda c: (c["diff"], c["word"]))

    max_id = 0
    for w in existing:
        m = re.match(r"w(\d+)$", str(w.get("id", "")))
        if m:
            max_id = max(max_id, int(m.group(1)))

    words = list(existing)
    example_dist = defaultdict(int)
    for w in words:
        example_dist[len(w.get("examples") or [])] += 1
    sense_total = sum(len(w.get("senses") or []) for w in words)
    for c in uniq:
        word = c["word"]
        av = all_books.get(word, [])
        examples = collect_examples(
            word, {"en": c["ex_en"], "cn": c["ex_cn"]}, av, tatoeba
        )
        senses = collect_senses(c["pos"], c["cn"], c["endef"], av)
        example_dist[len(examples)] += 1
        sense_total += len(senses)
        max_id += 1
        entry = {
            "id": f"w{max_id:04d}",
            "word": c["word"],
            "uk": c["uk"],
            "us": c["us"],
            "pos": c["pos"],
            "cn": c["cn"],
            "endef": c["endef"],
            "syn": c["syn"],
            "ex_en": c["ex_en"],
            "ex_cn": c["ex_cn"],
            "blank_en": c["blank_en"],
            "examples": examples,
            "senses": senses,
            "phrase": c["phrase"],
            "phrases": c.get("phrases") or [],
            "family": c.get("family") or [],
            "mnemonic": c["mnemonic"],
            "diff": c["diff"],
        }
        apply_fixes(entry)
        words.append(entry)

    idf = build_idf(words)
    wn_mod = load_wordnet()
    syn_with = 0
    syn_total = 0
    syn_pool = 0
    for w in words:
        if w["word"] in existing_words and w.get("synInfo") is not None:
            syn_info = w.get("synInfo") or []
        else:
            syn_info = curate_synonyms(w, all_books, idf, wn_mod)
            w["syn"] = [x["word"] for x in syn_info]
            w["synInfo"] = syn_info
        if syn_info:
            syn_with += 1
            syn_pool += sum(1 for x in syn_info if x.get("pick"))
        syn_total += len(syn_info)

    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "words.json").write_text(
        json.dumps(words, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
    )
    (OUT / "words.js").write_text(
        "window.WORDS = "
        + json.dumps(words, ensure_ascii=False, separators=(",", ":"))
        + ";\n",
        encoding="utf-8",
    )

    from collections import Counter

    dist = Counter(w["diff"] for w in words)
    sizes = {
        "words.json": (OUT / "words.json").stat().st_size,
        "words.js": (OUT / "words.js").stat().st_size,
    }
    print(
        f"existing={len(existing)} new={len(uniq)} candidates={len(candidates)} "
        f"picked={len(words)} tiers={dict(dist)} sizes={sizes}"
    )
    print(
        f"examples_dist={dict(sorted(example_dist.items()))} "
        f"avg_senses={sense_total / max(len(words), 1):.2f} "
        f"all_books={len(all_books)} tatoeba_index={len(tatoeba)}"
    )
    print(
        f"syn_words={syn_with}/{len(words)} syn_avg={syn_total / max(len(words), 1):.2f} "
        f"syn_pick_pool={syn_pool} wordnet={'on' if wn_mod else 'off'} "
        f"family={sum(1 for w in words if w.get('family'))} "
        f"phrases={sum(1 for w in words if w.get('phrases'))}"
    )


if __name__ == "__main__":
    main()
