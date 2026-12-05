#!/usr/bin/env python3
"""
test_option1_phrase_align.py
============================
Option 1 Prototype: Constrained AI Phrase-Alignment Pass on Existing Tipiṭaka Translations
(Zero re-translation — aligns existing sentence translations to source Pāḷi phrases).

Features:
  - 100% Python stdlib (sqlite3, zlib, json, urllib.request) — no pip packages required.
  - Reads sentence-aligned Pāḷi (`tipitaka.db:chapter_text_pack`) and existing translations
    (`translation_{lang}.db:chapter_trans_pack`) plus optional `my_nissaya` phrase hints.
  - Supports Gemini (`GEMINI_API_KEY`), OpenRouter (`OPENROUTER_API_KEY`), OpenAI (`OPENAI_API_KEY`),
    or `--dry-run` (offline prompt & token estimator).
  - Deterministically validates that target words match the existing translation and Pāḷi
    anchors come from the source Pāḷi sentence.
  - Renders clean inline Nissaya prose:
      "At that time (tena samayena) the Blessed One (buddho bhagavā) was dwelling (viharati)..."
    keeping punctuation outside parentheses.

Usage examples:
  # Run live on the opening 6 sentences of Pārājikapāḷi (vin01m.mul ch 0, English):
  python3 scripts/test_option1_phrase_align.py --book vin01m.mul --chapter 0 --lang en --para-start 4 --limit-sentences 6

  # Test Vietnamese on Brahmajālasutta (s0101m.mul ch 0):
  python3 scripts/test_option1_phrase_align.py --book s0101m.mul --chapter 0 --lang vi --para-start 5 --limit-sentences 5

  # Offline dry-run (no API key needed):
  python3 scripts/test_option1_phrase_align.py --dry-run

  # Real run (defaults to --provider gemini --model gemini-flash-lite-latest):
  python3 scripts/test_option1_phrase_align.py --api-key "YOUR_GEMINI_API_KEY" --book vin01m.mul --chapter 0 --lang en --para-start 4 --limit-sentences 6
"""

import argparse
import json
import os
import pathlib
import re
import sqlite3
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timezone
import unicodedata
import urllib.error
import urllib.request
import zlib
from typing import Any, Dict, List, Optional, Tuple


ROOT_DIR = pathlib.Path(__file__).resolve().parent.parent
DEFAULT_DB_DIR = ROOT_DIR / "server_api" / "db"
DEFAULT_PROVIDER = "gemini"
DEFAULT_GEMINI_MODEL = "gemini-flash-lite-latest"

SYSTEM_PROMPT = """You are a scholarly Pāḷi-to-Translation phrase aligner for the Chaṭṭha Saṅgāyana Tipiṭaka.
You will receive a JSON array of already-translated canonical sentences: each item has `id`, `pali`, and `trans` (plus optional `nissaya_hint`).

CRITICAL RULES:
1. DO NOT re-translate, rewrite, add, or omit ANY words in `trans`. Joining your target segments in order MUST reconstruct `trans` verbatim.
2. Segment `trans` into natural, meaningful short phrases (1–6 words each) in the exact order they appear in `trans`, and pair each target phrase with the exact corresponding Pāḷi word(s) from `pali` (lowercase Roman Pāḷi, stripped of sentence-ending periods/quotes).
3. Keep leading paragraph/section numbers (e.g. "1.") or pure bridging words that have no explicit Pāḷi counterpart paired with `""` (empty string).
4. Every non-empty Pāḷi span MUST come directly from `pali` (do not invent Pāḷi words; keep compounds like `naḷerupucimandamūle` intact).
5. Return ONLY valid JSON matching:
{"items": [{"id": "...", "pairs": [["target phrase", "pali phrase"], ...]}]}"""


def load_dotenv_if_present() -> None:
    for candidate in (ROOT_DIR / "server_api" / ".env", ROOT_DIR / ".env"):
        if not candidate.exists():
            continue
        for raw_line in candidate.read_text(encoding="utf-8", errors="ignore").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            k = k.strip()
            v = v.strip().strip('"').strip("'")
            if k and k not in os.environ:
                os.environ[k] = v


def read_chapter_sentence_pairs(
    db_dir: pathlib.Path,
    book_code: str,
    chapter_index: int,
    lang: str,
    para_start: int = 0,
    limit_sentences: int = 6,
) -> List[Dict[str, Any]]:
    tipitaka_path = db_dir / "tipitaka.db"
    trans_path = db_dir / f"translation_{lang}.db"
    nissaya_path = db_dir / "translation_my_nissaya.db"

    if not tipitaka_path.exists():
        raise FileNotFoundError(f"Missing {tipitaka_path}")
    if not trans_path.exists():
        raise FileNotFoundError(f"Missing {trans_path}")

    with sqlite3.connect(str(tipitaka_path)) as tdb:
        prow = tdb.execute(
            "SELECT ctp.data_z FROM chapter_text_pack ctp "
            "JOIN books b ON b.id = ctp.book_id "
            "WHERE b.code = ? AND ctp.chapter_index = ? LIMIT 1",
            (book_code, chapter_index),
        ).fetchone()
    if not prow or not prow[0]:
        raise ValueError(f"No chapter_text_pack found for {book_code} ch {chapter_index}")

    with sqlite3.connect(str(trans_path)) as ldb:
        trow = ldb.execute(
            "SELECT data_z FROM chapter_trans_pack WHERE book_code = ? AND chapter_index = ? LIMIT 1",
            (book_code, chapter_index),
        ).fetchone()
    if not trow or not trow[0]:
        raise ValueError(f"No chapter_trans_pack found for {book_code} ch {chapter_index} in {trans_path.name}")

    nissaya_by_para: Dict[int, str] = {}
    if nissaya_path.exists():
        try:
            with sqlite3.connect(str(nissaya_path)) as ndb:
                nrow = ndb.execute(
                    "SELECT data_z FROM chapter_trans_pack WHERE book_code = ? AND chapter_index = ? LIMIT 1",
                    (book_code, chapter_index),
                ).fetchone()
                if nrow and nrow[0]:
                    for item in json.loads(zlib.decompress(nrow[0])):
                        if isinstance(item, list) and len(item) >= 3 and item[2]:
                            nissaya_by_para[int(item[0])] = str(item[2])
        except Exception:
            pass

    pali_pack = json.loads(zlib.decompress(prow[0]))
    trans_pack = json.loads(zlib.decompress(trow[0]))

    pali_sents_by_para: Dict[int, Dict[int, str]] = {}
    pali_full_by_para: Dict[int, str] = {}
    for item in pali_pack:
        if not isinstance(item, list) or len(item) < 2:
            continue
        pi = int(item[0])
        sents = item[2] if len(item) > 2 and isinstance(item[2], list) else []
        smap = {int(s[0]): str(s[1]).strip() for s in sents if isinstance(s, list) and len(s) >= 2 and str(s[1]).strip()}
        pali_sents_by_para[pi] = smap
        pali_full_by_para[pi] = str(item[1]) if item[1] is not None else " ".join(smap.values())

    collected: List[Dict[str, Any]] = []
    for item in trans_pack:
        if not isinstance(item, list) or len(item) < 3:
            continue
        pi = int(item[0])
        if pi < para_start:
            continue
        para_num = item[1]
        full_trans = str(item[2] or "").strip()
        tsents = item[3] if len(item) > 3 and isinstance(item[3], list) else []
        psmap = pali_sents_by_para.get(pi, {})

        # Extract Pāḷi phrase boundaries from my_nissaya if available (Pāḷi keys converted not needed, just chunk count/boundaries)
        nis_raw = nissaya_by_para.get(pi, "")

        if tsents and psmap:
            for s in tsents:
                if not isinstance(s, list) or len(s) < 2:
                    continue
                lid = int(s[0])
                t_txt = str(s[1] or "").strip()
                p_txt = psmap.get(lid, "").strip()
                if not t_txt or not p_txt:
                    continue
                # Skip tiny 1-2 word structural headers unless requested
                if len(p_txt.split()) < 3 and para_num is None:
                    continue
                entry: Dict[str, Any] = {
                    "id": f"p{pi}_l{lid}",
                    "para_index": pi,
                    "para_num": para_num,
                    "line_id": lid,
                    "pali": p_txt,
                    "trans": t_txt,
                }
                if nis_raw and lid == 1:
                    entry["has_nissaya_ref"] = True
                collected.append(entry)
                if 0 < limit_sentences <= len(collected):
                    return collected
        elif full_trans and pali_full_by_para.get(pi):
            p_txt = pali_full_by_para[pi].strip()
            if len(p_txt.split()) < 3 and para_num is None:
                continue
            collected.append({
                "id": f"p{pi}_l1",
                "para_index": pi,
                "para_num": para_num,
                "line_id": 1,
                "pali": p_txt,
                "trans": full_trans,
            })
            if 0 < limit_sentences <= len(collected):
                return collected

    return collected


def normalize_words(text: str) -> List[str]:
    cleaned = unicodedata.normalize("NFC", text).lower()
    cleaned = (
        cleaned.replace("ṁ", "ṃ")
        .replace("’", "'")
        .replace("‘", "'")
        .replace("“", '"')
        .replace("”", '"')
    )
    cleaned = re.sub(
        r"[^\w\u0300-\u036F\u0900-\u0DFF\u0E00-\u109F\u1780-\u17FF\u1E00-\u1EFF]+",
        " ",
        cleaned,
        flags=re.UNICODE,
    )
    return [w for w in cleaned.split() if w]


def format_inline_nissaya(pairs: List[List[str]]) -> str:
    """
    Render [["At that time", "tena samayena"], ["at Verañjā,", "verañjāyaṃ"], ...]
    as: "At that time (tena samayena) at Verañjā (verañjāyaṃ), ..."
    keeping trailing punctuation neatly outside the parentheses.
    """
    pieces: List[str] = []
    for pair in pairs:
        if not isinstance(pair, list) or len(pair) == 0:
            continue
        target = str(pair[0] or "").strip()
        pali = str(pair[1] or "").strip() if len(pair) > 1 else ""
        if not target:
            continue
        if not pali:
            pieces.append(target)
            continue

        m = re.match(r"^(.*?)([,.;:!?”’\"')\]»]+)$", target, flags=re.DOTALL)
        if m and m.group(1).strip():
            core, punct = m.group(1).rstrip(), m.group(2)
            pieces.append(f"{core} ({pali}){punct}")
        else:
            pieces.append(f"{target} ({pali})")

    out = " ".join(pieces)
    out = re.sub(r"\s+([,.;:!?])", r"\1", out)
    return out


def validate_alignment(pali_sent: str, orig_trans: str, pairs: List[List[str]]) -> Dict[str, Any]:
    reconstructed = " ".join(str(p[0]).strip() for p in pairs if isinstance(p, list) and len(p) >= 1 and str(p[0]).strip())
    reconstructed_clean = re.sub(r"\s+([,.;:!?])", r"\1", reconstructed).strip()
    orig_clean = re.sub(r"\s+", " ", orig_trans).strip()

    orig_words = normalize_words(orig_clean)
    recon_words = normalize_words(reconstructed_clean)
    exact_words_match = orig_words == recon_words

    pali_norm_blob = " ".join(normalize_words(pali_sent))
    pali_tokens_total = 0
    pali_tokens_grounded = 0
    for p in pairs:
        if not isinstance(p, list) or len(p) < 2 or not p[1]:
            continue
        for pw in normalize_words(str(p[1])):
            if not pw or pw.isdigit():
                continue
            pali_tokens_total += 1
            # Match exact token or sandhi stem prefix (>=4 chars) inside source Pāḷi sentence
            stem = pw[:-1] if len(pw) >= 5 else pw
            if pw in pali_norm_blob or (len(stem) >= 4 and stem in pali_norm_blob):
                pali_tokens_grounded += 1

    grounded_pct = 100.0 if pali_tokens_total == 0 else (pali_tokens_grounded / pali_tokens_total) * 100.0
    return {
        "exact_string_match": reconstructed_clean == orig_clean,
        "exact_words_match": exact_words_match,
        "pali_grounded_pct": round(grounded_pct, 1),
        "pair_count": len(pairs),
    }


def parse_gemini_response(raw_resp: Dict[str, Any]) -> Tuple[Dict[str, Any], Dict[str, int]]:
    parts = raw_resp.get("candidates", [{}])[0].get("content", {}).get("parts", [])
    text_chunks = [
        str(p.get("text", ""))
        for p in parts
        if isinstance(p, dict) and not p.get("thought") and p.get("text")
    ]
    cand_text = "".join(text_chunks).strip() or "{}"
    if cand_text.startswith("```"):
        cand_text = re.sub(r"^```(?:json)?\s*", "", cand_text)
        cand_text = re.sub(r"\s*```$", "", cand_text).strip()
    parsed = json.loads(cand_text)
    u = raw_resp.get("usageMetadata", {})
    usage = {
        "prompt_tokens": int(u.get("promptTokenCount", 0)),
        "completion_tokens": int(u.get("candidatesTokenCount", 0)),
        "thought_tokens": int(u.get("thoughtsTokenCount", 0)),
        "total_tokens": int(u.get("totalTokenCount", 0)),
    }
    return parsed, usage


def call_gemini(
    api_key: str,
    model: str = DEFAULT_GEMINI_MODEL,
    batch_payload: Optional[List[Dict[str, str]]] = None,
    vertex_express: bool = False,
) -> Tuple[Dict[str, Any], Dict[str, int], str]:
    m_name = model or DEFAULT_GEMINI_MODEL
    user_text = json.dumps(batch_payload or [], ensure_ascii=False)

    # Note: Do NOT inject thinkingBudget: 0 — Flash-Lite already disables thinking by default,
    # and newer Gemini 3+ Flash-Lite endpoints reject thinkingBudget: 0 with HTTP 400 INVALID_ARGUMENT.
    req_body: Dict[str, Any] = {
        "systemInstruction": {"parts": [{"text": SYSTEM_PROMPT}]},
        "contents": [{"role": "user", "parts": [{"text": user_text}]}],
        "generationConfig": {
            "temperature": 0.1,
            "responseMimeType": "application/json",
        },
    }
    data = json.dumps(req_body).encode("utf-8")
    headers = {
        "Content-Type": "application/json",
        "x-goog-api-key": api_key,
    }

    if vertex_express:
        url = f"https://aiplatform.googleapis.com/v1beta1/publishers/google/models/{m_name}:generateContent"
    else:
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{m_name}:generateContent"

    req = urllib.request.Request(url, data=data, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            raw_resp = json.loads(resp.read().decode("utf-8"))
        parsed, usage = parse_gemini_response(raw_resp)
        return parsed, usage, m_name
    except urllib.error.HTTPError as e:
        err_txt = e.read().decode("utf-8", errors="ignore")
        raise RuntimeError(f"HTTP {e.code} on {m_name}: {err_txt[:300]}") from e


def call_openai_compatible(
    api_key: str,
    base_url: str,
    model: str,
    batch_payload: List[Dict[str, str]],
) -> Tuple[Dict[str, Any], Dict[str, int], str]:
    url = f"{base_url.rstrip('/')}/chat/completions"
    req_body = {
        "model": model,
        "temperature": 0.1,
        "response_format": {"type": "json_object"},
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": json.dumps(batch_payload, ensure_ascii=False)},
        ],
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(req_body).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        raw_resp = json.loads(resp.read().decode("utf-8"))
    content = raw_resp["choices"][0]["message"]["content"]
    u = raw_resp.get("usage", {})
    usage = {
        "prompt_tokens": int(u.get("prompt_tokens", 0)),
        "completion_tokens": int(u.get("completion_tokens", 0)),
        "thought_tokens": 0,
        "total_tokens": int(u.get("total_tokens", 0)),
    }
    return json.loads(content), usage, model


def resolve_provider(requested: str = DEFAULT_PROVIDER, explicit_key: str = "") -> Tuple[str, str]:
    prov = requested or DEFAULT_PROVIDER
    if explicit_key:
        return prov, explicit_key
    if prov in ("gemini", "vertex"):
        env_gemini = os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY") or ""
        return (prov, env_gemini) if env_gemini else ("", "")
    if prov == "openrouter":
        k = os.environ.get("OPENROUTER_API_KEY", "")
        return ("openrouter", k) if k else ("", "")
    if prov == "openai":
        k = os.environ.get("OPENAI_API_KEY", "")
        return ("openai", k) if k else ("", "")
    return "", ""


def compute_pair_coverage(pairs: List[List[str]]) -> float:
    total_words = 0
    aligned_words = 0
    for p in pairs:
        if not isinstance(p, list) or len(p) == 0 or not p[0]:
            continue
        words = normalize_words(str(p[0]))
        total_words += len(words)
        if len(p) > 1 and p[1] and str(p[1]).strip():
            aligned_words += len(words)
    if total_words == 0:
        return 1.0 if pairs else 0.0
    return round(aligned_words / total_words, 3)


def write_inline_nissaya_db(
    db_dir: pathlib.Path,
    book_code: str,
    chapter_index: int,
    lang: str,
    output_records: List[Dict[str, Any]],
    pack_source: str = "ai",
    model: str = DEFAULT_GEMINI_MODEL,
    provider: str = DEFAULT_PROVIDER,
) -> pathlib.Path:
    db_path = db_dir / "inline_nissaya.db"
    db_path.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(str(db_path)) as conn:
        conn.execute("PRAGMA journal_mode = WAL")
        conn.execute("PRAGMA synchronous = NORMAL")
        conn.execute(
            "CREATE TABLE IF NOT EXISTS inline_nissaya_packs ("
            "book_code TEXT NOT NULL, "
            "chapter_index INTEGER NOT NULL, "
            "lang TEXT NOT NULL, "
            "source TEXT NOT NULL DEFAULT 'ai', "
            "model TEXT NOT NULL DEFAULT '', "
            "provider TEXT NOT NULL DEFAULT '', "
            "aligned_sentences INTEGER NOT NULL DEFAULT 0, "
            "total_sentences INTEGER NOT NULL DEFAULT 0, "
            "updated_at TEXT NOT NULL, "
            "data_z BLOB NOT NULL, "
            "PRIMARY KEY (book_code, chapter_index, lang)"
            ")"
        )
        existing_row = conn.execute(
            "SELECT source, data_z FROM inline_nissaya_packs WHERE book_code = ? AND chapter_index = ? AND lang = ? LIMIT 1",
            (book_code, chapter_index, lang),
        ).fetchone()
        paragraphs: Dict[str, List[Dict[str, Any]]] = {}
        if existing_row and existing_row[1]:
            try:
                existing_pack = json.loads(zlib.decompress(existing_row[1]).decode("utf-8"))
                if isinstance(existing_pack, dict) and isinstance(existing_pack.get("paragraphs"), dict):
                    paragraphs = existing_pack["paragraphs"]
            except Exception:
                pass

        grouped: Dict[str, List[Dict[str, Any]]] = {}
        for rec in output_records:
            pi_str = str(rec["para_index"])
            cov = compute_pair_coverage(rec["pairs"])
            grouped.setdefault(pi_str, []).append({
                "line": int(rec["line_id"]),
                "pairs": rec["pairs"],
                "source": rec.get("source", pack_source),
                "coverage": cov,
            })
        for pi_str, sents in grouped.items():
            paragraphs[pi_str] = sorted(sents, key=lambda x: x["line"])

        cov_sum = 0.0
        cov_count = 0
        aligned_count = 0
        for sents in paragraphs.values():
            for s in sents:
                cov_sum += float(s.get("coverage", 0.0))
                cov_count += 1
                if s.get("source") in ("ai", "prebuilt"):
                    aligned_count += 1
        avg_cov = round(cov_sum / cov_count, 3) if cov_count else 0.0
        final_source = "ai" if aligned_count > 0 and pack_source != "prebuilt" else pack_source
        now_iso = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")

        pack_obj = {
            "source": final_source,
            "aligned": aligned_count > 0,
            "model": model,
            "provider": provider,
            "coverage": avg_cov,
            "alignedSentences": aligned_count,
            "totalSentences": cov_count,
            "updatedAt": now_iso,
            "paragraphs": paragraphs,
        }
        data_z = zlib.compress(json.dumps(pack_obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8"), level=9)
        conn.execute(
            "INSERT INTO inline_nissaya_packs "
            "(book_code, chapter_index, lang, source, model, provider, aligned_sentences, total_sentences, updated_at, data_z) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) "
            "ON CONFLICT(book_code, chapter_index, lang) DO UPDATE SET "
            "source = excluded.source, model = excluded.model, provider = excluded.provider, "
            "aligned_sentences = excluded.aligned_sentences, total_sentences = excluded.total_sentences, "
            "updated_at = excluded.updated_at, data_z = excluded.data_z",
            (book_code, chapter_index, lang, final_source, model, provider, aligned_count, cov_count, now_iso, data_z),
        )
        conn.commit()
    return db_path


def run_self_test(db_dir: pathlib.Path) -> int:
    sents = read_chapter_sentence_pairs(db_dir, "vin01m.mul", 0, "en", para_start=4, limit_sentences=2)
    assert len(sents) == 2, f"Expected 2 sentences, got {len(sents)}"
    s0 = sents[0]
    sample_pairs = [
        ["At that time", "tena samayena"],
        ["the Blessed One", "buddho bhagavā"],
        ["was dwelling", "viharati"],
        ["at Verañjā,", "verañjāyaṃ"],
        ["at the foot of the Nimba tree of Naḷeru,", "naḷerupucimandamūle"],
        ["together with", "saddhiṃ"],
        ["a great", "mahatā"],
        ["Saṅgha", "bhikkhusaṅghena"],
        ["of five hundred bhikkhus.", "pañcamattehi bhikkhusatehi"],
    ]
    inline = format_inline_nissaya(sample_pairs)
    metrics = validate_alignment(s0["pali"], s0["trans"], sample_pairs)
    packed_len = len(zlib.compress(json.dumps([sample_pairs], ensure_ascii=False).encode("utf-8"), level=9))
    print("=== Self-Test on vin01m.mul ch 0 (p4_l1) ===")
    print(f"PĀḶI  : {s0['pali']}")
    print(f"ORIG  : {s0['trans']}")
    print(f"INLINE: {inline}")
    print(f"VALID : {metrics} | zlib_bytes={packed_len} B")
    assert metrics["exact_string_match"] is True, f"String mismatch: {metrics}"
    assert metrics["exact_words_match"] is True, f"Words mismatch: {metrics}"
    assert metrics["pali_grounded_pct"] == 100.0, f"Grounding mismatch: {metrics}"
    assert "at Verañjā (verañjāyaṃ)," in inline
    assert "of five hundred bhikkhus (pañcamattehi bhikkhusatehi)." in inline
    assert resolve_provider(DEFAULT_PROVIDER, "AIzaSySampleKey") == ("gemini", "AIzaSySampleKey")
    parsed_mock, _ = parse_gemini_response({
        "candidates": [{"content": {"parts": [
            {"thought": True, "text": "internal reasoning"},
            {"text": '```json\n{"items": [{"id": "p4_l1", "pairs": []}]}\n```'},
        ]}}],
        "usageMetadata": {"promptTokenCount": 10, "candidatesTokenCount": 20, "totalTokenCount": 30},
    })
    assert parsed_mock["items"][0]["id"] == "p4_l1"

    with tempfile.TemporaryDirectory() as tmpdir:
        tmp_db_dir = pathlib.Path(tmpdir)
        db_file = write_inline_nissaya_db(
            tmp_db_dir,
            "vin01m.mul",
            0,
            "en",
            [{**s0, "pairs": sample_pairs, "source": "ai"}],
            pack_source="ai",
            model=DEFAULT_GEMINI_MODEL,
            provider="gemini",
        )
        assert db_file.name == "inline_nissaya.db"
        assert db_file.exists()
        with sqlite3.connect(str(db_file)) as conn:
            row = conn.execute(
                "SELECT source, model, aligned_sentences, data_z FROM inline_nissaya_packs "
                "WHERE book_code='vin01m.mul' AND chapter_index=0 AND lang='en'"
            ).fetchone()
            assert row is not None and row[0] == "ai" and row[2] == 1
            decoded = json.loads(zlib.decompress(row[3]).decode("utf-8"))
            assert decoded["paragraphs"]["4"][0]["line"] == s0["line_id"]

    print("✓ Self-test passed (100% verbatim word preservation, inline_nissaya.db write/read & Gemini defaults).")
    return 0


def main() -> int:
    load_dotenv_if_present()

    parser = argparse.ArgumentParser(description="Test Option 1: Constrained AI & DPD Phrase-Alignment on Tipiṭaka Sentences")
    parser.add_argument("--book", default="vin01m.mul", help="Book code (default: vin01m.mul)")
    parser.add_argument("--chapter", type=int, default=0, help="0-based chapter index (default: 0)")
    parser.add_argument("--lang", default="en", help="Translation language code (default: en)")
    parser.add_argument("--para-start", type=int, default=4, help="Starting para_index (default: 4)")
    parser.add_argument("--limit-sentences", type=int, default=6, help="Max sentences to align (0 = whole chapter)")
    parser.add_argument("--batch-size", type=int, default=6, help="Sentences per LLM request (default: 6)")
    parser.add_argument(
        "--engine",
        choices=["dpd", "llm", "hybrid"],
        default="llm",
        help="Alignment engine: dpd (zero-cost deterministic), llm (AI), hybrid (DPD + AI fallback for low-coverage)",
    )
    parser.add_argument(
        "--provider",
        choices=["gemini", "vertex", "openrouter", "openai"],
        default=DEFAULT_PROVIDER,
        help=f"LLM provider (default: {DEFAULT_PROVIDER})",
    )
    parser.add_argument("--api-key", default="", help="Explicit API key (overrides GEMINI_API_KEY / OPENROUTER_API_KEY / OPENAI_API_KEY)")
    parser.add_argument(
        "--model",
        default=DEFAULT_GEMINI_MODEL,
        help=f"Model name (default: {DEFAULT_GEMINI_MODEL})",
    )
    parser.add_argument("--db-dir", default=str(DEFAULT_DB_DIR), help="Path to server_api/db")
    parser.add_argument("--out", default="", help="Optional path to save aligned JSON output")
    parser.add_argument("--write-db", "--write-cache-db", dest="write_db", action="store_true", help="Write aligned chapter pack to server_api/db/inline_nissaya.db")
    parser.add_argument("--dry-run", action="store_true", help="Inspect sentences & estimate tokens without API call")
    parser.add_argument("--self-test", action="store_true", help="Run offline validation self-test on vin01m.mul")
    args = parser.parse_args()

    db_dir = pathlib.Path(args.db_dir)
    if args.self_test:
        return run_self_test(db_dir)

    sentences = read_chapter_sentence_pairs(
        db_dir,
        args.book,
        args.chapter,
        args.lang,
        para_start=args.para_start,
        limit_sentences=args.limit_sentences,
    )
    if not sentences:
        print("No matching translated sentences found.", file=sys.stderr)
        return 1

    print(f"=== Option 1 Phrase-Alignment Prototype ({args.engine.upper()}) ===")
    print(f"Book: {args.book} | Chapter: {args.chapter} | Lang: {args.lang} | Sentences loaded: {len(sentences)}")

    if args.dry_run:
        sample_payload = [{"id": s["id"], "pali": s["pali"], "trans": s["trans"]} for s in sentences]
        n = len(sentences)
        est_in = (len(SYSTEM_PROMPT) + len(json.dumps(sample_payload, ensure_ascii=False))) // 4
        est_out = int(est_in * 1.45)
        in_per_sent = est_in / n
        out_per_sent = est_out / n
        mula_cost = (450_000 * in_per_sent / 1e6) * 0.05 + (450_000 * out_per_sent / 1e6) * 0.20
        all_cost = (1_600_000 * in_per_sent / 1e6) * 0.05 + (1_600_000 * out_per_sent / 1e6) * 0.20
        print(f"\n[Dry Run] Loaded {n} aligned sentences (~{est_in} est. input tokens, ~{est_out} est. output tokens):")
        print(f"[Dry Run] Est. Flash-Lite Batch cost: ~${mula_cost:.2f} for Mūla (~450k sents) | ~${all_cost:.2f} for all 217 books (~1.6M sents) per language")
        for s in sentences[:4]:
            print(f"\n  [{s['id']}] PĀḶI : {s['pali']}")
            print(f"  [{s['id']}] TRANS: {s['trans']}")
        return 0

    total_usage = {"prompt_tokens": 0, "completion_tokens": 0, "thought_tokens": 0, "total_tokens": 0}
    results_by_id: Dict[str, List[List[str]]] = {}
    source_by_id: Dict[str, str] = {}
    used_model = args.model
    provider = args.engine
    t_start = time.perf_counter()

    if args.engine != "llm":
        print("NOTE: DPD heuristic engine was retired due to low accuracy; using AI alignment (llm).", file=sys.stderr)

    llm_targets = sentences
    provider, api_key = resolve_provider(args.provider, args.api_key)
    if not provider:
        print(
            "ERROR: No API key found. Set GEMINI_API_KEY, OPENROUTER_API_KEY, or OPENAI_API_KEY (or pass --dry-run).",
            file=sys.stderr,
        )
        return 1
    else:
        for i in range(0, len(llm_targets), max(1, args.batch_size)):
                batch = llm_targets[i : i + max(1, args.batch_size)]
                payload = [{"id": s["id"], "pali": s["pali"], "trans": s["trans"]} for s in batch]

                try:
                    if provider in ("gemini", "vertex"):
                        parsed, usage, used_model = call_gemini(
                            api_key,
                            args.model or DEFAULT_GEMINI_MODEL,
                            payload,
                            vertex_express=(provider == "vertex"),
                        )
                    elif provider == "openrouter":
                        or_model = "google/gemini-2.5-flash-lite" if args.model == DEFAULT_GEMINI_MODEL else args.model
                        parsed, usage, used_model = call_openai_compatible(
                            api_key,
                            "https://openrouter.ai/api/v1",
                            or_model,
                            payload,
                        )
                    else:
                        oa_model = "gpt-4o-mini" if args.model == DEFAULT_GEMINI_MODEL else args.model
                        parsed, usage, used_model = call_openai_compatible(
                            api_key,
                            "https://api.openai.com/v1",
                            oa_model,
                            payload,
                        )
                except Exception as err:
                    err_str = str(err)
                    print(f"\nAPI request failed ({provider}): {err_str}", file=sys.stderr)
                    if provider == "vertex" and ("billing" in err_str.lower() or "403" in err_str):
                        print(
                            "TIP: Keys starting with 'AQ.' are Google Cloud Vertex AI keys (which require GCP billing once the 90-day Express trial ends).\n"
                            "     For the FREE Gemini API tier (no billing needed), create an 'AIza...' key at https://aistudio.google.com/apikey",
                            file=sys.stderr,
                        )
                    else:
                        print("Pass a valid key via --api-key YOUR_KEY or GEMINI_API_KEY / OPENROUTER_API_KEY / OPENAI_API_KEY.", file=sys.stderr)
                    return 1

                for k in total_usage:
                    total_usage[k] += usage.get(k, 0)

                sent_by_id = {s["id"]: s for s in batch}
                for item in parsed.get("items", []):
                    if isinstance(item, dict) and "id" in item and isinstance(item.get("pairs"), list):
                        sid = str(item["id"])
                        s_ref = sent_by_id.get(sid)
                        if not s_ref:
                            continue
                        m = validate_alignment(s_ref["pali"], s_ref["trans"], item["pairs"])
                        if m["exact_words_match"] and m["pali_grounded_pct"] >= 65.0:
                            results_by_id[sid] = item["pairs"]
                            source_by_id[sid] = "ai"

    elapsed = time.perf_counter() - t_start
    if args.engine == "dpd":
        print(f"Engine: dpd (zero-cost) | Elapsed: {elapsed:.2f}s\n")
    else:
        print(f"Engine: {args.engine} | Provider: {provider} | Model: {used_model} | Elapsed: {elapsed:.2f}s\n")

    output_records: List[Dict[str, Any]] = []
    exact_word_matches = 0
    grounded_scores: List[float] = []
    cov_scores: List[float] = []

    for s in sentences:
        pairs = results_by_id.get(s["id"], [])
        inline_text = format_inline_nissaya(pairs) if pairs else s["trans"]
        metrics = validate_alignment(s["pali"], s["trans"], pairs) if pairs else {
            "exact_string_match": False,
            "exact_words_match": False,
            "pali_grounded_pct": 0.0,
            "pair_count": 0,
        }
        cov = compute_pair_coverage(pairs)
        if metrics["exact_words_match"]:
            exact_word_matches += 1
        grounded_scores.append(metrics["pali_grounded_pct"])
        cov_scores.append(cov)

        print(f"--- [{s['id']}] (src={source_by_id.get(s['id'], args.engine)}, words_preserved={metrics['exact_words_match']}, pali_grounded={metrics['pali_grounded_pct']}%, coverage={cov}) ---")
        print(f"PĀḶI  : {s['pali']}")
        print(f"ORIG  : {s['trans']}")
        print(f"INLINE: {inline_text}\n")

        output_records.append({
            **s,
            "pairs": pairs,
            "source": source_by_id.get(s["id"], args.engine),
            "coverage": cov,
            "inline_nissaya": inline_text,
            "validation": metrics,
        })

    packed_bytes = len(zlib.compress(json.dumps([r["pairs"] for r in output_records], ensure_ascii=False).encode("utf-8"), level=9))
    n = len(sentences)
    in_per_sent = total_usage["prompt_tokens"] / n
    out_per_sent = total_usage["completion_tokens"] / n
    bytes_per_sent = packed_bytes / n
    avg_grounded = sum(grounded_scores) / len(grounded_scores) if grounded_scores else 0.0
    avg_cov = sum(cov_scores) / len(cov_scores) if cov_scores else 0.0

    mula_sents = 450_000
    all_sents = 1_600_000
    mula_cost = (mula_sents * in_per_sent / 1e6) * 0.05 + (mula_sents * out_per_sent / 1e6) * 0.20
    all_cost = (all_sents * in_per_sent / 1e6) * 0.05 + (all_sents * out_per_sent / 1e6) * 0.20

    print("=== Summary & Batch Cost Projection ===")
    print(f"Verbatim word preservation : {exact_word_matches}/{n} ({exact_word_matches / n * 100:.1f}%)")
    print(f"Pāḷi token grounding       : {avg_grounded:.1f}%")
    print(f"Average phrase coverage    : {avg_cov * 100:.1f}%")
    print(f"Actual tokens used         : {total_usage['prompt_tokens']} in + {total_usage['completion_tokens']} out "
          f"({in_per_sent:.1f} in/sent, {out_per_sent:.1f} out/sent)")
    print(f"Compressed zlib pack size  : {packed_bytes} B for {n} sentences (~{bytes_per_sent:.1f} B/sent -> "
          f"~{mula_sents * bytes_per_sent / (1024 * 1024):.1f} MB for Mūla)")
    if args.engine != "dpd":
        print(f"Est. Flash-Lite Batch cost : ~${mula_cost:.2f} for Mūla (~450k sents) | ~${all_cost:.2f} for all 217 books (~1.6M sents) per language")

    if args.out:
        out_path = pathlib.Path(args.out)
        out_path.write_text(json.dumps(output_records, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"Saved JSON results to: {out_path}")

    if args.write_db:
        pack_src = "ai" if any(r["source"] == "ai" for r in output_records) else "unaligned"
        db_path = write_inline_nissaya_db(
            db_dir,
            args.book,
            args.chapter,
            args.lang,
            output_records,
            pack_source=pack_src,
            model=used_model,
            provider=provider,
        )
        print(f"Wrote chapter pack ({pack_src}) to: {db_path}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
