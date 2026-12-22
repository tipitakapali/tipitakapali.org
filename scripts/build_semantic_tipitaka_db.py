#!/usr/bin/env python3
"""
Build `server_api/db/semantic_tipitaka.db` across all 217 Tipitaka books.

Reads `tipitaka.db` (Pali + metadata) and `translation_en.db` (English),
chunks passages along section/sutta boundaries (<= 170 words), embeds them with
`intfloat/multilingual-e5-small` (384-dim, unit-normalized, quantized to int8),
and stores:
  - semantic_meta
  - meta_blobs ('filter_tags_u16le': 16-bit pitaka/layer/nikaya bitmask)
  - vector_blocks (8192-row int8 slabs)
  - chunks (book_code, chapter_index, para_start, para_end, para_num, pitaka, layer, nikaya, title)
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import pathlib
import re
import sqlite3
import sys
import time
import zlib
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import torch
from transformers import AutoModel, AutoTokenizer

HEADING_RENDS = {"nikaya", "book", "chapter", "title", "subhead", "section", "centre"}
HTML_TAG_RE = re.compile(r"<[^>]+>")
WS_RE = re.compile(r"\s+")

# 16-bit filter_tag bitmask
BIT_VINAYA = 1 << 0
BIT_SUTTA = 1 << 1
BIT_ABHIDHAMMA = 1 << 2
BIT_PITAKA_ANNA = 1 << 3

BIT_MULA = 1 << 4
BIT_ATTHA = 1 << 5
BIT_TIKA = 1 << 6
BIT_LAYER_ANNA = 1 << 7

BIT_DN = 1 << 8
BIT_MN = 1 << 9
BIT_SN = 1 << 10
BIT_AN = 1 << 11
BIT_KN = 1 << 12
BIT_DHP = 1 << 13
BIT_JA = 1 << 14

BLOCK_ROWS = 8192
MAX_CHUNK_WORDS = 170
LONG_PARA_SPLIT_WORDS = 220


def clean_text(raw: str) -> str:
    if not raw:
        return ""
    s = HTML_TAG_RE.sub(" ", raw)
    return WS_RE.sub(" ", s).strip()


def classify_book(code: str, category: str, nikaya: str) -> Tuple[str, str, int]:
    c_low = (code or "").lower()
    cat_low = (category or "").lower()
    nik_low = (nikaya or "").lower()

    # Layer
    if cat_low == "mūla" or c_low.endswith(".mul"):
        layer = "mula"
        layer_bit = BIT_MULA
    elif cat_low == "aṭṭhakathā" or c_low.endswith(".att"):
        layer = "attha"
        layer_bit = BIT_ATTHA
    elif cat_low == "ṭīkā" or c_low.endswith(".tik"):
        layer = "tika"
        layer_bit = BIT_TIKA
    else:
        layer = "anna"
        layer_bit = BIT_LAYER_ANNA

    # Pitaka
    if c_low.startswith("vin") or "vinaya" in nik_low:
        pitaka = "vinaya"
        pitaka_bit = BIT_VINAYA
    elif c_low.startswith("abh") or "abhidhamma" in nik_low:
        pitaka = "abhidhamma"
        pitaka_bit = BIT_ABHIDHAMMA
    elif c_low.startswith("s0") or "sutta" in nik_low or "nikāy" in nik_low:
        pitaka = "sutta"
        pitaka_bit = BIT_SUTTA
    else:
        pitaka = "anna"
        pitaka_bit = BIT_PITAKA_ANNA

    # Nikaya bits (Dhp/Ja also set KN)
    nik_bits = 0
    if c_low.startswith("s01") or "dīgha" in nik_low:
        nik_bits |= BIT_DN
    if c_low.startswith("s02") or "majjhima" in nik_low:
        nik_bits |= BIT_MN
    if c_low.startswith("s03") or "saṃyutta" in nik_low:
        nik_bits |= BIT_SN
    if c_low.startswith("s04") or "aṅguttara" in nik_low:
        nik_bits |= BIT_AN
    if c_low.startswith("s05") or "khuddaka" in nik_low:
        nik_bits |= BIT_KN
    if c_low.startswith("s0502"):
        nik_bits |= BIT_DHP | BIT_KN
    if c_low.startswith("s0513") or c_low.startswith("s0514"):
        nik_bits |= BIT_JA | BIT_KN

    return pitaka, layer, (pitaka_bit | layer_bit | nik_bits)


def build_embed_text(pitaka: str, book_title: str, sec_title: str, en_text: str, pali_text: str) -> str:
    pit_label = {
        "vinaya": "Vinaya",
        "sutta": "Sutta",
        "abhidhamma": "Abhidhamma",
        "anna": "Treatise",
    }.get(pitaka, "Tipiṭaka")
    header = " · ".join(x for x in (pit_label, book_title, sec_title) if x)
    if en_text:
        pali_snip = " ".join(pali_text.split()[:65])
        if pali_snip:
            return f"passage: [{header}] {en_text} | Pāḷi: {pali_snip}"
        return f"passage: [{header}] {en_text}"
    pali_snip = " ".join(pali_text.split()[:160])
    return f"passage: [{header}] Pāḷi: {pali_snip}"


def extract_chunks(db_dir: pathlib.Path, limit_books: int = 0) -> Tuple[List[Dict[str, Any]], int]:
    t0 = time.time()
    tdb = sqlite3.connect(str(db_dir / "tipitaka.db"))
    edb = sqlite3.connect(str(db_dir / "translation_en.db"))

    titles = dict(tdb.execute("SELECT id, val FROM cp_titles").fetchall())
    rends = dict(tdb.execute("SELECT id, val FROM cp_small").fetchall())
    books_sql = "SELECT id, code, title, nikaya, category FROM books ORDER BY id"
    if limit_books > 0:
        books_sql += f" LIMIT {int(limit_books)}"
    books = tdb.execute(books_sql).fetchall()

    para_meta: Dict[Tuple[int, int], List[Tuple[int, Optional[str], str, str, str]]] = {}
    for bid, cidx, ctid, stid, pidx, pnum, rid in tdb.execute(
        "SELECT book_id, chapter_index, chapter_title_id, sutta_title_id, para_index, para_num, rend_id "
        "FROM canon_paragraphs_raw ORDER BY book_id, chapter_index, para_index"
    ):
        para_meta.setdefault((bid, cidx), []).append(
            (pidx, pnum, titles.get(ctid, "") or "", titles.get(stid, "") or "", rends.get(rid, "") or "")
        )

    en_packs: Dict[Tuple[str, int], bytes] = {}
    for bcode, cidx, dz in edb.execute("SELECT book_code, chapter_index, data_z FROM chapter_trans_pack"):
        if dz:
            en_packs[(bcode, int(cidx))] = dz

    chunks: List[Dict[str, Any]] = []

    for bid, bcode, btitle, nikaya, cat in books:
        pitaka, layer, ftag = classify_book(bcode, cat, nikaya)
        for cidx, dz in tdb.execute(
            "SELECT chapter_index, data_z FROM chapter_text_pack WHERE book_id = ? ORDER BY chapter_index",
            (bid,),
        ):
            pali_rows: Dict[int, str] = {}
            pali_sents: Dict[int, List[str]] = {}
            for r in json.loads(zlib.decompress(dz).decode("utf-8")):
                if not isinstance(r, list) or len(r) < 2:
                    continue
                pi = int(r[0])
                sents = (
                    [clean_text(s[1]) for s in r[2] if isinstance(s, list) and len(s) >= 2 and clean_text(s[1])]
                    if len(r) > 2 and isinstance(r[2], list)
                    else []
                )
                txt = clean_text(r[1]) if r[1] else " ".join(sents)
                if txt:
                    pali_rows[pi] = txt
                if sents:
                    pali_sents[pi] = sents

            edz = en_packs.get((bcode, int(cidx)))
            en_rows: Dict[int, str] = {}
            en_sents: Dict[int, List[str]] = {}
            if edz:
                for r in json.loads(zlib.decompress(edz).decode("utf-8")):
                    if not isinstance(r, list) or len(r) < 3:
                        continue
                    pi = int(r[0])
                    sents = (
                        [clean_text(s[1]) for s in r[3] if isinstance(s, list) and len(s) >= 2 and clean_text(s[1])]
                        if len(r) > 3 and isinstance(r[3], list)
                        else []
                    )
                    txt = clean_text(r[2]) if r[2] else " ".join(sents)
                    if txt:
                        en_rows[pi] = txt
                    if sents:
                        en_sents[pi] = sents

            metas = para_meta.get((bid, int(cidx)), [])

            cur_p_start: Optional[int] = None
            cur_p_end: Optional[int] = None
            cur_pnum: Optional[str] = None
            cur_sec_title = ""
            cur_en: List[str] = []
            cur_pali: List[str] = []
            cur_words = 0
            cur_stid = ""
            has_body = False

            def flush_chunk() -> None:
                nonlocal cur_p_start, cur_p_end, cur_pnum, cur_sec_title, cur_en, cur_pali, cur_words, has_body
                if cur_p_start is None or (not cur_en and not cur_pali):
                    return
                en_joined = " ".join(cur_en).strip()
                pali_joined = " ".join(cur_pali).strip()
                if en_joined or pali_joined:
                    chunks.append(
                        {
                            "book_code": bcode,
                            "chapter_index": int(cidx),
                            "para_start": int(cur_p_start),
                            "para_end": int(cur_p_end if cur_p_end is not None else cur_p_start),
                            "para_num": cur_pnum or str(cur_p_start),
                            "pitaka": pitaka,
                            "layer": layer,
                            "nikaya": nikaya or "",
                            "title": cur_sec_title,
                            "filter_tag": ftag,
                            "embed_text": build_embed_text(pitaka, btitle or bcode, cur_sec_title, en_joined, pali_joined),
                        }
                    )
                cur_p_start = None
                cur_p_end = None
                cur_pnum = None
                cur_en = []
                cur_pali = []
                cur_words = 0
                has_body = False

            for pidx, pnum, ctitle, stitle, rend in metas:
                pt = pali_rows.get(pidx, "")
                et = en_rows.get(pidx, "")
                if not pt and not et:
                    continue

                sec_title = stitle or ctitle or cur_sec_title
                w = len(et.split()) if et else len(pt.split())
                is_head = rend in HEADING_RENDS and w < 25

                # Split very long single paragraphs by sentences if available
                if w > LONG_PARA_SPLIT_WORDS and (pidx in en_sents or pidx in pali_sents):
                    flush_chunk()
                    s_en = en_sents.get(pidx, [])
                    s_pa = pali_sents.get(pidx, [])
                    if s_en:
                        win_en: List[str] = []
                        win_pa: List[str] = []
                        win_w = 0
                        for idx_s, se in enumerate(s_en):
                            sw = len(se.split())
                            if win_en and win_w + sw > MAX_CHUNK_WORDS:
                                chunks.append(
                                    {
                                        "book_code": bcode,
                                        "chapter_index": int(cidx),
                                        "para_start": int(pidx),
                                        "para_end": int(pidx),
                                        "para_num": str(pnum) if pnum is not None else str(pidx),
                                        "pitaka": pitaka,
                                        "layer": layer,
                                        "nikaya": nikaya or "",
                                        "title": sec_title,
                                        "filter_tag": ftag,
                                        "embed_text": build_embed_text(
                                            pitaka, btitle or bcode, sec_title, " ".join(win_en), " ".join(win_pa)
                                        ),
                                    }
                                )
                                win_en, win_pa, win_w = [], [], 0
                            win_en.append(se)
                            if idx_s < len(s_pa):
                                win_pa.append(s_pa[idx_s])
                            win_w += sw
                        if win_en:
                            chunks.append(
                                {
                                    "book_code": bcode,
                                    "chapter_index": int(cidx),
                                    "para_start": int(pidx),
                                    "para_end": int(pidx),
                                    "para_num": str(pnum) if pnum is not None else str(pidx),
                                    "pitaka": pitaka,
                                    "layer": layer,
                                    "nikaya": nikaya or "",
                                    "title": sec_title,
                                    "filter_tag": ftag,
                                    "embed_text": build_embed_text(
                                        pitaka, btitle or bcode, sec_title, " ".join(win_en), " ".join(win_pa)
                                    ),
                                }
                            )
                        cur_stid = stitle or cur_stid
                        continue

                if has_body and ((stitle and stitle != cur_stid) or is_head or cur_words + w > MAX_CHUNK_WORDS):
                    flush_chunk()

                if cur_p_start is None:
                    cur_p_start = pidx
                    cur_pnum = str(pnum) if pnum is not None else str(pidx)
                    cur_sec_title = sec_title
                elif pnum is not None and not cur_pnum:
                    cur_pnum = str(pnum)

                cur_p_end = pidx
                cur_sec_title = sec_title or cur_sec_title
                cur_stid = stitle or cur_stid
                if et:
                    cur_en.append(et)
                if pt:
                    cur_pali.append(pt)
                cur_words += w
                if not is_head:
                    has_body = True

            flush_chunk()

    tdb.close()
    edb.close()
    print(f"[chunk] Extracted {len(chunks)} chunks from {len(books)} books in {time.time() - t0:.2f}s", flush=True)
    return chunks, len(books)


def embed_chunks_int8(
    chunks: List[Dict[str, Any]],
    model_name: str,
    batch_size: int,
    max_length: int,
) -> np.ndarray:
    n = len(chunks)
    if n == 0:
        return np.zeros((0, 384), dtype=np.int8)

    if torch.backends.mps.is_available():
        device = torch.device("mps")
    elif torch.cuda.is_available():
        device = torch.device("cuda")
    else:
        device = torch.device("cpu")

    print(f"[embed] Loading {model_name} on device={device} (batch_size={batch_size}, max_length={max_length})...", flush=True)
    tokenizer = AutoTokenizer.from_pretrained(model_name)
    model = AutoModel.from_pretrained(model_name)
    if device.type in ("mps", "cuda"):
        model = model.to(device=device, dtype=torch.float16)
    else:
        model = model.to(device=device)
    model.eval()

    dim = int(getattr(model.config, "hidden_size", 384))
    all_vecs = np.empty((n, dim), dtype=np.int8)

    # Sort by text length to minimize padding waste
    order = sorted(range(n), key=lambda i: len(chunks[i]["embed_text"]))
    total_batches = (n + batch_size - 1) // batch_size
    t_start = time.time()

    with torch.inference_mode():
        for b_idx in range(total_batches):
            lo = b_idx * batch_size
            hi = min(lo + batch_size, n)
            batch_ids = order[lo:hi]
            texts = [chunks[i]["embed_text"] for i in batch_ids]

            enc = tokenizer(
                texts,
                padding=True,
                truncation=True,
                max_length=max_length,
                return_tensors="pt",
            )
            enc = {k: v.to(device) for k, v in enc.items()}
            out = model(**enc)
            mask = enc["attention_mask"].unsqueeze(-1).bool()
            hidden = out.last_hidden_state.masked_fill(~mask, 0.0)
            summed = hidden.sum(dim=1, dtype=torch.float32)
            counts = mask.sum(dim=1, dtype=torch.float32).clamp(min=1e-9)
            emb = summed / counts
            emb = torch.nn.functional.normalize(emb, p=2, dim=1)
            vecs = emb.cpu().numpy()
            q = np.clip(np.round(vecs * 127.0), -127, 127).astype(np.int8)
            all_vecs[batch_ids] = q

            if device.type == "mps" and (b_idx + 1) % 200 == 0:
                torch.mps.empty_cache()

            if (b_idx + 1) % 100 == 0 or (b_idx + 1) == total_batches:
                done = hi
                elapsed = max(0.001, time.time() - t_start)
                rate = done / elapsed
                eta = (n - done) / max(1e-6, rate)
                print(
                    f"[embed] {done}/{n} ({100.0 * done / n:.1f}%) | {rate:.1f} chunks/s | ETA {eta:.0f}s",
                    flush=True,
                )

    return all_vecs


def write_semantic_db(
    out_db: pathlib.Path,
    chunks: List[Dict[str, Any]],
    all_vecs: np.ndarray,
    model_name: str,
    book_count: int,
) -> None:
    out_db.parent.mkdir(parents=True, exist_ok=True)
    tmp_db = out_db.with_suffix(".db.tmp")
    if tmp_db.exists():
        tmp_db.unlink()

    t0 = time.time()
    conn = sqlite3.connect(str(tmp_db))
    conn.execute("PRAGMA journal_mode = OFF")
    conn.execute("PRAGMA synchronous = OFF")
    conn.execute("PRAGMA temp_store = MEMORY")

    conn.executescript(
        """
        CREATE TABLE semantic_meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        CREATE TABLE meta_blobs (
            key TEXT PRIMARY KEY,
            data BLOB NOT NULL
        );
        CREATE TABLE vector_blocks (
            block_index INTEGER PRIMARY KEY,
            start_id INTEGER NOT NULL,
            count INTEGER NOT NULL,
            data BLOB NOT NULL
        );
        CREATE TABLE chunks (
            chunk_id INTEGER PRIMARY KEY,
            book_code TEXT NOT NULL,
            chapter_index INTEGER NOT NULL,
            para_start INTEGER NOT NULL,
            para_end INTEGER NOT NULL,
            para_num TEXT,
            pitaka TEXT NOT NULL,
            layer TEXT NOT NULL,
            nikaya TEXT,
            title TEXT
        );
        """
    )

    n, dim = all_vecs.shape
    meta_rows = [
        ("model", model_name),
        ("dim", str(dim)),
        ("chunk_count", str(n)),
        ("book_count", str(book_count)),
        ("quantization", "int8_scale127"),
        ("created_at", datetime.datetime.now(datetime.timezone.utc).isoformat()),
    ]
    conn.executemany("INSERT INTO semantic_meta (key, value) VALUES (?, ?)", meta_rows)

    filter_tags = np.array([c["filter_tag"] for c in chunks], dtype="<u2")
    conn.execute(
        "INSERT INTO meta_blobs (key, data) VALUES (?, ?)",
        ("filter_tags_u16le", filter_tags.tobytes()),
    )

    block_rows = []
    for block_idx, start in enumerate(range(0, n, BLOCK_ROWS)):
        end = min(start + BLOCK_ROWS, n)
        block_rows.append((block_idx, start, end - start, np.ascontiguousarray(all_vecs[start:end]).tobytes()))
    conn.executemany(
        "INSERT INTO vector_blocks (block_index, start_id, count, data) VALUES (?, ?, ?, ?)",
        block_rows,
    )

    chunk_rows = (
        (
            i,
            c["book_code"],
            c["chapter_index"],
            c["para_start"],
            c["para_end"],
            c["para_num"],
            c["pitaka"],
            c["layer"],
            c["nikaya"],
            c["title"],
        )
        for i, c in enumerate(chunks)
    )
    conn.executemany(
        "INSERT INTO chunks (chunk_id, book_code, chapter_index, para_start, para_end, para_num, pitaka, layer, nikaya, title) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        chunk_rows,
    )
    conn.execute("CREATE INDEX idx_chunks_loc ON chunks (book_code, chapter_index, para_start)")
    conn.commit()
    conn.close()

    os.replace(str(tmp_db), str(out_db))
    size_mb = out_db.stat().st_size / (1024 * 1024)
    print(f"[db] Wrote {out_db} ({size_mb:.2f} MB, {n} chunks) in {time.time() - t0:.2f}s", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description="Build semantic_tipitaka.db for all 217 Tipitaka books.")
    parser.add_argument("--db-dir", default="server_api/db", help="Directory containing tipitaka.db and translation_en.db")
    parser.add_argument("--out-db", default="server_api/db/semantic_tipitaka.db", help="Output SQLite DB path")
    parser.add_argument("--model", default="intfloat/multilingual-e5-small", help="HuggingFace embedding model")
    parser.add_argument("--batch-size", type=int, default=128, help="Embedding batch size")
    parser.add_argument("--max-length", type=int, default=320, help="Tokenizer max_length")
    parser.add_argument("--limit-books", type=int, default=0, help="Optional book limit for smoke testing (0 = all)")
    args = parser.parse_args()

    db_dir = pathlib.Path(args.db_dir).resolve()
    out_db = pathlib.Path(args.out_db).resolve()

    chunks, book_count = extract_chunks(db_dir, limit_books=args.limit_books)
    all_vecs = embed_chunks_int8(chunks, args.model, batch_size=args.batch_size, max_length=args.max_length)
    write_semantic_db(out_db, chunks, all_vecs, args.model, book_count)


if __name__ == "__main__":
    main()
