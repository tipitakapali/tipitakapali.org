#!/usr/bin/env python3
"""
build_inline_nissaya_db.py
==========================
Production AI phrase-alignment builder for Tipiṭaka Pāḷi Inline Nissaya mode.
Calls AI models (Gemini / Vertex / OpenRouter / OpenAI / NVIDIA NIM) to accurately align
existing canonical translations phrase-by-phrase to their source Pāḷi text
(zero re-translation — 100% verbatim target preservation verified), and saves
compressed chapter packs directly into:

    server_api/db/inline_nissaya.db

100% Python stdlib (sqlite3, zlib, json, urllib.request, concurrent.futures).
Zero pip dependencies required.

Usage examples:
  # Check what is currently stored in server_api/db/inline_nissaya.db:
  python3 scripts/build_inline_nissaya_db.py --status

  # Estimate chapters, sentences, tokens, and cost for Vinaya Mūla (English):
  python3 scripts/build_inline_nissaya_db.py --book vin01m.mul --chapter all --lang en --dry-run

  # Align 1 chapter with Gemini and save to server_api/db/inline_nissaya.db:
  GEMINI_API_KEY=... python3 scripts/build_inline_nissaya_db.py --book vin01m.mul --chapter 0 --lang en

  # Align an entire book with 4 concurrent workers (auto-resumes if interrupted):
  GEMINI_API_KEY=... python3 scripts/build_inline_nissaya_db.py --book vin01m.mul --chapter all --lang en --workers 4

  # Align all Mūla books across English & Vietnamese:
  GEMINI_API_KEY=... python3 scripts/build_inline_nissaya_db.py --scope mula --chapter all --lang en,vi --workers 4

  # Export / import Gemini Batch API JSONL (50% cost reduction for bulk runs):
  python3 scripts/build_inline_nissaya_db.py --scope mula --chapter all --lang en --export-batch-jsonl /tmp/mula_en_requests.jsonl
  python3 scripts/build_inline_nissaya_db.py --import-batch-jsonl /tmp/mula_en_results.jsonl --model gemini-flash-lite-latest

  # Align 1 chapter with NVIDIA NIM (Kimi K3.1 Pro, free tier):
  NVIDIA_API_KEY=... python3 scripts/build_inline_nissaya_db.py --provider nvidia --book vin01m.mul --chapter 0 --lang en

  # Run built-in self-tests:
  python3 scripts/build_inline_nissaya_db.py --self-test
"""

import argparse
import base64
import concurrent.futures
import fcntl
import hashlib
import json
import os
import pathlib
import random
import re
import shutil
import socket
import sqlite3
import ssl
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import zlib
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Dict, List, Optional, Tuple


ROOT_DIR = pathlib.Path(__file__).resolve().parent.parent
DEFAULT_DB_DIR = ROOT_DIR / "server_api" / "db"
DEFAULT_OUT_DB = DEFAULT_DB_DIR / "inline_nissaya.db"

DEFAULT_PROVIDER = "gemini"
NVIDIA_BASE_URL = "https://integrate.api.nvidia.com/v1"
DEFAULT_MODELS = {
    "gemini": "gemini-flash-lite-latest",
    "vertex": "gemini-flash-lite-latest",
    "openrouter": "google/gemini-flash-lite-latest",
    "openai": "gpt-4o-mini",
    "nvidia": "moonshotai/kimi-k3.1-pro",
    "agy": "agy-default",
}

SYSTEM_PROMPT = """You are a scholarly Pāḷi-to-Translation phrase aligner for the Chaṭṭha Saṅgāyana Tipiṭaka (Inline Nissaya mode).
You will receive a JSON array of already-translated canonical sentences. Each item has:
- `id`: unique sentence identifier
- `pali`: the exact Roman Pāḷi sentence
- `trans`: the exact translation sentence in the target language
- `dpd_glossary`: Digital Pāḷi Dictionary (DPD) definitions for the Pāḷi words in `pali`.

CRITICAL RULES:
1. DO NOT re-translate, rewrite, reorder, add, or omit ANY words or punctuation in `trans`. Joining all target phrases `pair[0]` in order MUST reconstruct `trans` verbatim.
2. ALIGN BY MEANING USING `dpd_glossary`, NEVER BY WORD POSITION! Pāḷi word order (SOV) differs from English/modern translations (SVO). NEVER blindly zip word 1 to word 1, word 2 to word 2!
3. Segment `trans` into natural, meaningful short phrases (1–7 words each) in the exact order they appear in `trans`, and pair each phrase with the EXACT Pāḷi word(s) from `pali` that express its meaning (lowercase Roman Pāḷi, NO punctuation or quotes).
4. NEVER pair a standalone article, auxiliary, or bare preposition ("The", "a", "who", "has", "from", "is", "at") by itself with a Pāḷi content noun/verb. Keep articles/prepositions attached to the noun/verb phrase they belong to (e.g. ["from the Sakyan clan,", "sakyakulā"], ["is dwelling", "viharati"]).
5. If a Pāḷi discourse particle (e.g. `khalu`, `bho`, `kho`, `ti`, `ca`) is NOT translated in `trans`, simply omit it — NEVER force it onto an unrelated translation word!
6. If a target phrase (e.g. section number "1." or bridging words) has no counterpart in `pali`, pair it with `""`.
7. Every non-empty Pāḷi span `pair[1]` MUST come verbatim from `pali` (keep compounds intact).

EXAMPLE INPUT:
[{"id":"ex1","pali":"Tena kho pana samayena bhagavā rājagahe viharati veḷuvane kalandakanivāpe.","trans":"Now at that time the Blessed One was dwelling at Rājagaha, in the Bamboo Grove, the Squirrels’ Feeding Ground.","dpd_glossary":{"tena":"by that; at that","kho":"indeed; truly","pana":"now; then; moreover","samayena":"at the time","bhagavā":"Blessed One; Fortunate One","rājagahe":"in Rājagaha","viharati":"lives; dwells; stays","veḷuvane":"in the Bamboo Grove [veḷu + vana]","kalandakanivāpe":"at the Squirrels' Feeding Ground [kalandaka + nivāpa]"}}]

EXAMPLE OUTPUT:
{"items":[{"id":"ex1","pairs":[["Now","pana"],["at that time","tena samayena"],["the Blessed One","bhagavā"],["was dwelling","viharati"],["at Rājagaha,","rājagahe"],["in the Bamboo Grove,","veḷuvane"],["the Squirrels’ Feeding Ground.","kalandakanivāpe"]]}]}

Return ONLY valid JSON matching:
{"items": [{"id": "...", "pairs": [["target phrase", "pali phrase"], ...]}]}"""

REPAIR_SYSTEM_PROMPT = """You are repairing failed Pāḷi-to-Translation phrase alignments for the Chaṭṭha Saṅgāyana Tipiṭaka.
Each input item includes `id`, `pali`, `trans`, `dpd_glossary`, `previous_error`, and `previous_pairs`.

FIX THE EXACT ERROR:
1. Concatenating all `pair[0]` in order MUST match every single word of `trans` verbatim — zero missing, duplicated, altered, or reordered words.
2. Match each phrase strictly by MEANING using `dpd_glossary` — NEVER zip words sequentially by position, and NEVER pair bare function words ("The", "who", "has", "from", "is", "at") with Pāḷi content nouns/verbs!
3. Every non-empty `pair[1]` MUST be copied verbatim (lowercase, stripped of punctuation/quotes) from `pali` — omit untranslated Pāḷi particles instead of forcing them onto wrong words.
4. Return ONLY valid JSON matching:
{"items": [{"id": "...", "pairs": [["target phrase", "pali phrase"], ...]}]}"""


def load_dotenv_if_present(extra_env_file: Optional[pathlib.Path] = None) -> None:
    candidates: List[pathlib.Path] = []
    if extra_env_file is not None:
        candidates.append(extra_env_file)
    candidates.extend([
        pathlib.Path.cwd() / ".env",
        ROOT_DIR / "server_api" / ".env",
        ROOT_DIR / ".env",
    ])
    for candidate in candidates:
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


# ══════════════════════════════════════════════════════════════════
# Telegram notifications & VPS Multi-Key Rotation (matches ai_client.py)
# ══════════════════════════════════════════════════════════════════

RATE_WINDOW_SECONDS = 60
DEFAULT_RPM_LIMIT = int(os.environ.get("AI_RPM_LIMIT", "3"))
DEFAULT_TPM_LIMIT = int(os.environ.get("AI_TPM_LIMIT", "250000"))
DEFAULT_NVIDIA_RPM_LIMIT = 35
DEFAULT_NVIDIA_TPM_LIMIT = 2_000_000
DEFAULT_MODEL_QUOTAS: Dict[str, Dict[str, int]] = {
    "gemini-flash-lite-latest": {"rpm": 13, "tpm": 240_000, "rpd": 497},
    "gemini-3.1-flash-lite": {"rpm": 13, "tpm": 240_000, "rpd": 497},
    "gemini-4-hydrogen": {"rpm": 4, "tpm": 240_000, "rpd": 17},
    "gemini-helium": {"rpm": 4, "tpm": 240_000, "rpd": 17},
    "gemini-3.8-flash": {"rpm": 4, "tpm": 240_000, "rpd": 17},
    "gemini-3.6-flash": {"rpm": 4, "tpm": 240_000, "rpd": 17},
    "gemini-4-live": {"rpm": 60, "tpm": 60_000, "rpd": 0},
    "moonshotai/kimi-k3.1-pro": {"rpm": 35, "tpm": 2_000_000, "rpd": 0},
}


def is_live_model(model: str) -> bool:
    """Return True if *model* uses the Gemini Multimodal Live WebSocket API."""
    return "live" in (model or "").strip().lower()


def is_kimi_k3_model(model: str) -> bool:
    """Return True if *model* is a Kimi K3 / K3.1 Pro model (always-thinking, fixed sampling)."""
    return "kimi-k3" in (model or "").strip().lower()


def is_neutrino_model(model: str) -> bool:
    """Return True if *model* is a Fermion Research Neutrino model (fermion serve)."""
    return "neutrino" in (model or "").strip().lower()


def _normalize_neutrino_reasoning_effort(effort: str) -> str:
    """Map CLI --effort values to Neutrino-2's reasoning_effort: none | minimal | low | medium | high | xhigh | max."""
    e = (effort or "").strip().lower()
    if e in ("off", "none"):
        return "none"
    if e in ("minimal", "low", "medium", "high", "xhigh", "max"):
        return e
    return "medium"


def _normalize_kimi_reasoning_effort(effort: str) -> str:
    """Map CLI --effort values to Kimi K3.1 Pro's supported reasoning_effort: low | high | max."""
    e = (effort or "").strip().lower()
    if e in ("", "off", "low"):
        return "low"
    if e in ("medium", "high"):
        return "high"
    if e in ("xhigh", "max"):
        return "max"
    return "low"
DEFAULT_GEMINI_FALLBACK_CHAIN = [
    m.strip()
    for m in os.environ.get(
        "GEMINI_MODELS",
        "gemini-flash-lite-latest,gemini-3.1-flash-lite,gemini-4-hydrogen,gemini-helium,gemini-3.8-flash,gemini-3.6-flash",
    ).split(",")
    if m.strip()
]


def _pt_day_key() -> str:
    """Google AI Studio free-tier RPD resets at midnight Pacific Time (UTC-8)."""
    pt_now = datetime.now(timezone.utc) - timedelta(hours=8)
    return pt_now.strftime("%Y-%m-%d")


def _seconds_until_pt_midnight() -> float:
    pt_now = datetime.now(timezone.utc) - timedelta(hours=8)
    next_mid = (pt_now + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
    return max(30.0, (next_mid - pt_now).total_seconds())


def _limits_for_model(
    model: str,
    rpm_override: Optional[int] = None,
    tpm_override: Optional[int] = None,
    rpd_override: Optional[int] = None,
    provider: str = "",
) -> Tuple[int, int, int]:
    profile = DEFAULT_MODEL_QUOTAS.get(str(model or "").strip(), {})
    default_rpm = DEFAULT_NVIDIA_RPM_LIMIT if provider == "nvidia" else DEFAULT_RPM_LIMIT
    default_tpm = DEFAULT_NVIDIA_TPM_LIMIT if provider == "nvidia" else DEFAULT_TPM_LIMIT
    rpm = rpm_override if rpm_override is not None else profile.get("rpm", default_rpm)
    tpm = tpm_override if tpm_override is not None else profile.get("tpm", default_tpm)
    rpd = rpd_override if rpd_override is not None else profile.get("rpd", 0)
    return max(1, int(rpm)), max(1000, int(tpm)), max(0, int(rpd))


def send_telegram(message: str) -> None:
    """Fire-and-forget Telegram notification using TELEGRAM_TOKEN & TELEGRAM_CHAT_ID."""
    try:
        token = os.environ.get("TELEGRAM_TOKEN", "").strip()
        chat_id = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
        if not token or not chat_id:
            return
        url = f"https://api.telegram.org/bot{token}/sendMessage"
        data = urllib.parse.urlencode({
            "chat_id": chat_id,
            "text": message,
            "parse_mode": "HTML",
        }).encode("utf-8")
        req = urllib.request.Request(url, data=data, method="POST")
        with urllib.request.urlopen(req, timeout=10):
            pass
    except Exception:
        pass


def estimate_tokens(text: str) -> int:
    return len(str(text or "")) // 4


def _key_id(key: str) -> str:
    return hashlib.sha256(key.encode("utf-8")).hexdigest()[:16]


def _key_state_file(model: str, override_base: Optional[str] = None) -> str:
    safe_model = re.sub(r"[^\w\-.]", "_", model or "default")
    base = override_base or os.environ.get("AI_KEY_STATE_FILE")
    if base:
        root, ext = os.path.splitext(base)
        return f"{root}_{safe_model}{ext or '.json'}"
    return os.path.join(tempfile.gettempdir(), f"gemini_key_rate_state_{safe_model}.json")


class AllKeysExhaustedError(RuntimeError):
    """Raised when every configured Gemini API key has been permanently removed or 429-parked."""


class KeyRotator:
    """
    Thread-safe & cross-process-safe round-robin Gemini API key rotator
    with per-key rolling 60s RPM/TPM budget and per-(model, key) 429 strike parking.
    """

    def __init__(
        self,
        keys: List[str],
        rpm_limit: Optional[int] = None,
        tpm_limit: Optional[int] = None,
        rpd_limit: Optional[int] = None,
        labels: Optional[Dict[str, str]] = None,
        state_file_override: Optional[str] = None,
        provider: str = "gemini",
    ):
        self._lock = threading.Lock()
        self._provider = (provider or "gemini").strip().lower()
        if not keys:
            if self._provider == "nvidia":
                raise RuntimeError(
                    "No NVIDIA API keys configured. "
                    "Set NVIDIA_API_KEY / NVIDIA_KEY_<N> env vars or pass --api-key / --api-keys."
                )
            raise RuntimeError(
                "No Gemini API keys configured. "
                "Set GEMINI_KEY_<N> / GEMINI_API_KEY env vars or pass --api-keys."
            )
        self._keys = list(keys)
        self._index = 0
        self._model_index = 0
        self._rpm_override = max(1, int(rpm_limit)) if rpm_limit is not None else None
        self._tpm_override = max(1000, int(tpm_limit)) if tpm_limit is not None else None
        self._rpd_override = max(0, int(rpd_limit)) if rpd_limit is not None else None
        self._state_file_override = state_file_override
        self._strikes429: Dict[str, Dict[str, int]] = {}
        self._dead_for_model: Dict[str, set] = {}
        self._labels = dict(labels) if labels else {k: f"key#{i + 1}" for i, k in enumerate(self._keys)}

    def _state_path(self, model: str) -> str:
        return _key_state_file(model, self._state_file_override)

    def _label(self, key: str) -> str:
        return self._labels.get(key, _key_id(key))

    def remaining_key_count(self) -> int:
        with self._lock:
            return len(self._keys)

    def mark_429(self, key: str, model: str) -> bool:
        kid = _key_id(key)
        label = self._label(key)
        with self._lock:
            counts = self._strikes429.setdefault(model, {})
            counts[kid] = counts.get(kid, 0) + 1
            n = counts[kid]
            if n >= 3:
                self._dead_for_model.setdefault(model, set()).add(kid)
                print(
                    f"[Gemini] {label} hit 3x 429 on {model} — parking it for this model.",
                    file=sys.stderr,
                )
                return True
        print(f"[Gemini] {label} 429 strike {n}/3 on {model}.", file=sys.stderr)
        return False

    def acquire(self, estimated_tokens: int = 0, model: str = "default") -> str:
        self._sync_dead_keys(model)
        while True:
            with self._lock:
                if not self._keys:
                    raise AllKeysExhaustedError("All Gemini API keys exhausted.")
                dead_here = self._dead_for_model.get(model, set())
                keys_snapshot = [k for k in self._keys if _key_id(k) not in dead_here]
                start_index = self._index
            if not keys_snapshot:
                raise AllKeysExhaustedError(
                    f"All keys 429-parked for model {model} (keys still live for other models)."
                )

            key, wait_seconds = self._try_reserve(keys_snapshot, start_index, estimated_tokens, model)
            if key is not None:
                with self._lock:
                    if key in self._keys:
                        self._index = (self._keys.index(key) + 1) % len(self._keys)
                return key

            wait_seconds = max(wait_seconds, 1.0)
            time.sleep(wait_seconds)
            self._sync_dead_keys(model)

    def reset_429_state(self) -> None:
        with self._lock:
            self._strikes429.clear()
            self._dead_for_model.clear()

    def acquire_from_pool(self, pool: "ModelPool", estimated_tokens: int = 0) -> Tuple[str, str]:
        """
        Rotate across ALL live models in `pool` and all live keys.
        Immediately picks another model if the current model is at its RPM/TPM cap
        or has exhausted its daily RPD; only sleeps if EVERY model is temporarily at RPM/TPM.
        """
        while True:
            models = pool.remaining()
            if not models:
                raise AllKeysExhaustedError("All Gemini models exhausted daily RPD or 429-parked.")

            with self._lock:
                if not self._keys:
                    raise AllKeysExhaustedError("All Gemini API keys exhausted.")
                m_start = self._model_index % len(models)

            min_wait: Optional[float] = None
            for offset in range(len(models)):
                m = models[(m_start + offset) % len(models)]
                self._sync_dead_keys(m)
                with self._lock:
                    dead_here = self._dead_for_model.get(m, set())
                    keys_snapshot = [k for k in self._keys if _key_id(k) not in dead_here]
                    k_start = self._index
                if not keys_snapshot:
                    pool.disable(m)
                    continue

                key, wait_s, rpd_exhausted = self._try_reserve_detailed(
                    keys_snapshot, k_start, estimated_tokens, m
                )
                if key is not None:
                    with self._lock:
                        if key in self._keys:
                            self._index = (self._keys.index(key) + 1) % len(self._keys)
                        self._model_index = (m_start + offset + 1) % max(1, len(models))
                    return key, m

                if rpd_exhausted:
                    print(
                        f"[Quota] {m} reached daily RPD limit across all keys — disabling for today.",
                        file=sys.stderr,
                    )
                    pool.disable(m)
                    continue

                if min_wait is None or wait_s < min_wait:
                    min_wait = wait_s

            if not pool.remaining():
                raise AllKeysExhaustedError("All Gemini models exhausted daily RPD or 429-parked.")
            time.sleep(max(min_wait if min_wait is not None else 1.0, 1.0))

    def _try_reserve(
        self,
        keys: List[str],
        start_index: int,
        estimated_tokens: int,
        model: str = "default",
    ) -> Tuple[Optional[str], float]:
        key, wait_s, _ = self._try_reserve_detailed(keys, start_index, estimated_tokens, model)
        return key, wait_s

    def _try_reserve_detailed(
        self,
        keys: List[str],
        start_index: int,
        estimated_tokens: int,
        model: str = "default",
    ) -> Tuple[Optional[str], float, bool]:
        now = time.time()
        day_key = _pt_day_key()
        rpm_limit, tpm_limit, rpd_limit = _limits_for_model(
            model, self._rpm_override, self._tpm_override, self._rpd_override, provider=self._provider
        )
        soonest_wait: Optional[float] = None
        n = len(keys)
        rpd_exhausted_count = 0

        with open(self._state_path(model), "a+", encoding="utf-8") as fh:
            fcntl.flock(fh, fcntl.LOCK_EX)
            try:
                state = self._read_state(fh)
                daily_all = state.setdefault("_daily", {})
                # Keep only today's PT date to prevent unbounded growth
                for old_day in [d for d in list(daily_all.keys()) if d != day_key]:
                    daily_all.pop(old_day, None)
                daily_today = daily_all.setdefault(day_key, {})

                for offset in range(n):
                    key = keys[(start_index + offset) % n]
                    kid = _key_id(key)
                    events = [
                        e for e in state.get(kid, [])
                        if isinstance(e, list) and len(e) >= 2 and now - e[0] < RATE_WINDOW_SECONDS
                    ]
                    req_count = len(events)
                    token_count = sum(int(e[1]) for e in events)
                    rpd_count = int(daily_today.get(kid, 0) or 0)

                    if rpd_limit > 0 and rpd_count >= rpd_limit:
                        rpd_exhausted_count += 1
                        state[kid] = events
                        continue

                    if req_count < rpm_limit and token_count + estimated_tokens <= tpm_limit:
                        events.append([now, estimated_tokens])
                        state[kid] = events
                        daily_today[kid] = rpd_count + 1
                        self._write_state(fh, state)
                        return key, 0.0, False

                    state[kid] = events
                    if events:
                        oldest = min(float(e[0]) for e in events)
                        key_wait = RATE_WINDOW_SECONDS - (now - oldest)
                        if soonest_wait is None or key_wait < soonest_wait:
                            soonest_wait = key_wait
                self._write_state(fh, state)
            finally:
                fcntl.flock(fh, fcntl.LOCK_UN)

        all_rpd_exhausted = (rpd_limit > 0 and rpd_exhausted_count >= n)
        return None, (soonest_wait if soonest_wait is not None else float(RATE_WINDOW_SECONDS)), all_rpd_exhausted

    @staticmethod
    def _read_state(fh) -> Dict[str, Any]:
        fh.seek(0)
        raw = fh.read()
        if not raw.strip():
            return {}
        try:
            parsed = json.loads(raw)
            return parsed if isinstance(parsed, dict) else {}
        except json.JSONDecodeError:
            return {}

    @staticmethod
    def _write_state(fh, state: Dict[str, Any]) -> None:
        fh.seek(0)
        fh.truncate()
        json.dump(state, fh, indent=2, sort_keys=True)
        fh.flush()
        os.fsync(fh.fileno())

    def remove(self, key: str, reason: Optional[str] = None, model: str = "default") -> None:
        kid = _key_id(key)
        label = self._label(key)
        now = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime())

        with self._lock:
            if key in self._keys:
                self._keys.remove(key)
                print(
                    f"[Gemini] Key removed: {label} (id={kid}) — {reason}. {len(self._keys)} remaining.",
                    file=sys.stderr,
                )

        with open(self._state_path(model), "a+", encoding="utf-8") as fh:
            fcntl.flock(fh, fcntl.LOCK_EX)
            try:
                state = self._read_state(fh)
                dead = set(state.get("_dead_keys", []))
                dead.add(kid)
                state["_dead_keys"] = sorted(dead)
                dead_info = state.setdefault("_dead_keys_info", {})
                dead_info[kid] = {"label": label, "reason": reason, "removed_at": now}
                self._write_state(fh, state)
            finally:
                fcntl.flock(fh, fcntl.LOCK_UN)

    def _sync_dead_keys(self, model: str = "default") -> None:
        with open(self._state_path(model), "a+", encoding="utf-8") as fh:
            fcntl.flock(fh, fcntl.LOCK_EX)
            try:
                state = self._read_state(fh)
            finally:
                fcntl.flock(fh, fcntl.LOCK_UN)

        dead = set(state.get("_dead_keys", []))
        if not dead:
            return
        with self._lock:
            self._keys = [k for k in self._keys if _key_id(k) not in dead]

    def record_result(
        self, key: str, success: bool, error: Optional[str] = None, model: str = "default"
    ) -> None:
        kid = _key_id(key)
        label = self._label(key)
        now_str = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime())
        with open(self._state_path(model), "a+", encoding="utf-8") as fh:
            fcntl.flock(fh, fcntl.LOCK_EX)
            try:
                state = self._read_state(fh)
                stats = state.setdefault("_stats", {})
                entry = stats.setdefault(kid, {
                    "label": label,
                    "success_count": 0,
                    "failure_count": 0,
                    "last_success_at": None,
                    "last_failure_at": None,
                    "last_error": None,
                })
                entry["label"] = label
                if success:
                    entry["success_count"] += 1
                    entry["last_success_at"] = now_str
                else:
                    entry["failure_count"] += 1
                    entry["last_failure_at"] = now_str
                    if error:
                        entry["last_error"] = error[:300]
                totals = state.setdefault("_totals", {"success_count": 0, "failure_count": 0})
                totals["success_count" if success else "failure_count"] += 1
                self._write_state(fh, state)
            finally:
                fcntl.flock(fh, fcntl.LOCK_UN)


def make_rotator(
    explicit_keys: List[str],
    rpm_limit: Optional[int] = None,
    tpm_limit: Optional[int] = None,
    rpd_limit: Optional[int] = None,
    state_file_override: Optional[str] = None,
    provider: str = "gemini",
) -> KeyRotator:
    """
    Build a KeyRotator from explicit keys (--api-keys), or GEMINI_KEY_<N> / NVIDIA_KEY_<N>
    env vars, falling back to GEMINI_API_KEY / GOOGLE_API_KEY / NVIDIA_API_KEY.
    """
    prov = (provider or "gemini").strip().lower()
    if explicit_keys:
        return KeyRotator(
            explicit_keys,
            rpm_limit=rpm_limit,
            tpm_limit=tpm_limit,
            rpd_limit=rpd_limit,
            state_file_override=state_file_override,
            provider=prov,
        )

    if prov == "nvidia":
        env_items = [
            (k, v.strip())
            for k, v in os.environ.items()
            if re.match(r"^NVIDIA_KEY_\d+$", k) and v.strip()
        ]
        env_items.sort(key=lambda kv: int(kv[0].rsplit("_", 1)[1]))
        if env_items:
            env_keys = [v for _, v in env_items]
            labels = {v: k for k, v in env_items}
            return KeyRotator(
                env_keys,
                rpm_limit=rpm_limit,
                tpm_limit=tpm_limit,
                rpd_limit=rpd_limit,
                labels=labels,
                state_file_override=state_file_override,
                provider=prov,
            )
        nv_val = os.environ.get("NVIDIA_API_KEY", "").strip()
        if nv_val:
            return KeyRotator(
                [nv_val],
                rpm_limit=rpm_limit,
                tpm_limit=tpm_limit,
                rpd_limit=rpd_limit,
                labels={nv_val: "NVIDIA_API_KEY"},
                state_file_override=state_file_override,
                provider=prov,
            )
        return KeyRotator(
            [],
            rpm_limit=rpm_limit,
            tpm_limit=tpm_limit,
            rpd_limit=rpd_limit,
            state_file_override=state_file_override,
            provider=prov,
        )

    env_items = [
        (k, v.strip())
        for k, v in os.environ.items()
        if re.match(r"^GEMINI_KEY_\d+$", k) and v.strip()
    ]
    env_items.sort(key=lambda kv: int(kv[0].rsplit("_", 1)[1]))
    if env_items:
        env_keys = [v for _, v in env_items]
        labels = {v: k for k, v in env_items}
        return KeyRotator(
            env_keys,
            rpm_limit=rpm_limit,
            tpm_limit=tpm_limit,
            rpd_limit=rpd_limit,
            labels=labels,
            state_file_override=state_file_override,
            provider=prov,
        )

    for fallback_var in ("GEMINI_API_KEY", "GOOGLE_API_KEY"):
        val = os.environ.get(fallback_var, "").strip()
        if val:
            return KeyRotator(
                [val],
                rpm_limit=rpm_limit,
                tpm_limit=tpm_limit,
                rpd_limit=rpd_limit,
                labels={val: fallback_var},
                state_file_override=state_file_override,
                provider=prov,
            )

    return KeyRotator(
        [],
        rpm_limit=rpm_limit,
        tpm_limit=tpm_limit,
        rpd_limit=rpd_limit,
        state_file_override=state_file_override,
        provider=prov,
    )


class ModelPool:
    """Thread-safe ordered Gemini model list with automatic fallback when all keys 429-park on a model."""

    def __init__(self, models: List[str]):
        self._lock = threading.Lock()
        self._models = [m for m in models if m]
        self._disabled: set = set()

    def current(self) -> Optional[str]:
        with self._lock:
            for m in self._models:
                if m not in self._disabled:
                    return m
            return None

    def remaining(self) -> List[str]:
        with self._lock:
            return [m for m in self._models if m not in self._disabled]

    def is_disabled(self, model: str) -> bool:
        with self._lock:
            return model in self._disabled

    def disable(self, model: str) -> None:
        with self._lock:
            if model not in self._disabled:
                self._disabled.add(model)
                rest = [x for x in self._models if x not in self._disabled]
                print(
                    f"[ModelPool] {model} disabled. Remaining: {', '.join(rest) if rest else 'NONE'}",
                    file=sys.stderr,
                )

    def reset_all(self) -> None:
        with self._lock:
            self._disabled.clear()

    def disable_current(self) -> None:
        with self._lock:
            for m in self._models:
                if m not in self._disabled:
                    self._disabled.add(m)
                    rest = [x for x in self._models if x not in self._disabled]
                    print(
                        f"[ModelPool] {m} — all keys 429-parked. Switching to: {', '.join(rest) if rest else 'NONE'}",
                        file=sys.stderr,
                    )
                    return


# Standalone function words that should NOT by themselves be paired with a Pāḷi content noun/verb
STANDALONE_FUNCTION_WORDS = {
    # English
    "the", "a", "an", "of", "at", "in", "on", "to", "for", "by", "from", "into", "upon",
    "is", "was", "are", "were", "be", "been", "being", "has", "have", "had", "do", "does", "did",
    "will", "would", "shall", "should", "can", "could", "may", "might", "must",
    "who", "whom", "whose", "which", "that", "this", "these", "those", "it", "its", "and", "or", "as",
    # Vietnamese
    "của", "các", "những", "là", "đang", "đã", "sẽ", "được", "bị", "về", "từ", "trong", "tại", "ở",
    # German / French / Spanish
    "der", "die", "das", "den", "dem", "des", "ein", "eine", "le", "la", "les", "un", "une", "el", "los", "las",
}

# Short Pāḷi particles / pronouns / copulas that CAN legitimately map to a short function word
PALI_FUNCTION_TOKENS = {
    "ca", "vā", "pi", "api", "na", "no", "mā", "hi", "tu", "so", "sā", "taṃ", "yaṃ", "yo", "yā",
    "te", "me", "ce", "iti", "ti", "eva", "kho", "khalu", "pana", "atha", "saddhiṃ", "saha",
    "sace", "yadi", "yathā", "tathā", "tena", "yena", "idha", "tatra", "tattha", "ettha",
    "hoti", "atthi", "ahosi", "bhavati", "honti", "santi", "natthi", "nāma", "bho", "bhante",
    "imā", "imaṃ", "ayaṃ", "idaṃ", "eso", "esā", "etaṃ", "tassa", "yassa", "tesaṃ", "yesaṃ",
}

_HTML_TAG_RE = re.compile(r"<[^>]+>")
_DPD_P_RE = re.compile(r"<div\s+class=[\"']?dpd[\"']?[^>]*>.*?<p[^>]*>(.*?)</p>", flags=re.IGNORECASE | re.DOTALL)
_DPD_GRAY_RE = re.compile(r"<span\s+class=[\"']?gray[\"']?[^>]*>.*?</span>", flags=re.IGNORECASE | re.DOTALL)
_PALI_CLEAN_RE = re.compile(r"^[^a-zāīūṅñṭḍṇḷṃ]+|[^a-zāīūṅñṭḍṇḷṃ]+$")


def clean_pali_token(word: str) -> str:
    w = str(word or "").lower().replace("ṁ", "ṃ").strip()
    return _PALI_CLEAN_RE.sub("", w)


def extract_dpd_compact_gloss(raw_defi: Any) -> str:
    """Extract compact POS + bold gloss + [compound] construction from DPD HTML."""
    if raw_defi is None:
        return ""
    if isinstance(raw_defi, (bytes, bytearray)):
        try:
            html = zlib.decompress(raw_defi).decode("utf-8", errors="replace")
        except Exception:
            html = raw_defi.decode("utf-8", errors="replace")
    else:
        html = str(raw_defi)

    # Strip @{"id":...}@ metadata prefix if present
    if html.startswith("@{"):
        end_meta = html.find("}@")
        if end_meta != -1:
            html = html[end_meta + 2 :]

    m = _DPD_P_RE.search(html)
    body = m.group(1) if m else html
    body = _DPD_GRAY_RE.sub("", body)
    body = _HTML_TAG_RE.sub(" ", body)
    body = (
        body.replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", '"')
        .replace("&#39;", "'")
    )
    body = re.sub(r"[✔✘✓✗●•]+", "", body)
    body = re.sub(r"\s+", " ", body).strip()
    if len(body) > 100:
        body = body[:97].rstrip(" ;,") + "…"
    return body


class DpdGlossaryLookup:
    """Thread-safe, cached DPD + Splitter glossary extractor backed by server_api/db/dictionaries.db."""

    def __init__(self, db_dir: pathlib.Path, max_cache: int = 20000):
        self.dict_path = db_dir / "dictionaries.db"
        self.enabled = self.dict_path.exists()
        self.dpd_id = 0
        self.splitter_id = 1
        self._max_cache = max_cache
        self._cache: Dict[str, str] = {}
        self._cache_lock = threading.Lock()
        self._local = threading.local()

        if self.enabled:
            try:
                conn = self._get_conn()
                row = conn.execute("SELECT value FROM dict_meta WHERE key = 'sources' LIMIT 1").fetchone()
                if row and row[0]:
                    sources = [s.strip().lower() for s in str(row[0]).split(",")]
                    if "dpd" in sources:
                        self.dpd_id = sources.index("dpd")
                    if "splitter" in sources:
                        self.splitter_id = sources.index("splitter")
            except Exception:
                self.enabled = False

    def _get_conn(self) -> sqlite3.Connection:
        conn = getattr(self._local, "conn", None)
        if conn is None:
            conn = sqlite3.connect(f"file:{self.dict_path}?mode=ro", uri=True, timeout=15.0)
            conn.execute("PRAGMA temp_store = MEMORY;")
            conn.execute("PRAGMA query_only = 1;")
            self._local.conn = conn
        return conn

    def _lookup_dpd_entries(self, conn: sqlite3.Connection, word: str, limit: int = 3) -> List[str]:
        rows = conn.execute(
            "SELECT defi_z FROM dict_entries WHERE source_id = ? AND word = ? LIMIT ?",
            (self.dpd_id, word, limit),
        ).fetchall()
        out: List[str] = []
        for (dz,) in rows:
            g = extract_dpd_compact_gloss(dz)
            if g and g not in out:
                out.append(g)
        return out

    def lookup_word(self, raw_word: str, _depth: int = 0) -> str:
        if not self.enabled:
            return ""
        w = clean_pali_token(raw_word)
        if not w or len(w) < 2 or w.isdigit():
            return ""

        with self._cache_lock:
            cached = self._cache.get(w)
        if cached is not None:
            return cached

        conn = self._get_conn()
        glosses: List[str] = []

        # 1. Direct DPD lookup
        glosses.extend(self._lookup_dpd_entries(conn, w, limit=2))

        # 2. Lemma lookup via dict_synonyms (handles inflected forms like samaṇo -> samaṇa, sakyakulā -> sakyakula)
        if len(glosses) < 2:
            syn_rows = conn.execute(
                "SELECT word FROM dict_synonyms WHERE synonym = ? LIMIT 6", (w,)
            ).fetchall()
            for (lemma,) in syn_rows:
                if lemma == w:
                    continue
                for g in self._lookup_dpd_entries(conn, lemma, limit=2):
                    if g not in glosses:
                        glosses.append(g)
                if len(glosses) >= 3:
                    break

        # 3. Compound / sandhi splitter fallback (e.g. cakkaṃva -> cakkaṃ + iva)
        if not glosses and _depth == 0:
            srow = conn.execute(
                "SELECT defi_z FROM dict_entries WHERE source_id = ? AND word = ? LIMIT 1",
                (self.splitter_id, w),
            ).fetchone()
            if srow and srow[0]:
                raw_split = (
                    zlib.decompress(srow[0]).decode("utf-8", errors="replace")
                    if isinstance(srow[0], (bytes, bytearray))
                    else str(srow[0])
                )
                first_opt = raw_split.split("@")[0].strip()
                parts = [clean_pali_token(p) for p in first_opt.split("+") if clean_pali_token(p)]
                if len(parts) >= 2:
                    part_glosses = []
                    for pt in parts[:4]:
                        pg = self.lookup_word(pt, _depth=1)
                        if pg:
                            short_pg = pg.split("|")[0].strip()
                            if len(short_pg) > 45:
                                short_pg = short_pg[:42].rstrip(" ;,") + "…"
                            part_glosses.append(f"{pt}: {short_pg}")
                    if part_glosses:
                        glosses.append(f"[{' + '.join(parts)}] " + " ; ".join(part_glosses))
                    else:
                        glosses.append(f"[{' + '.join(parts)}]")

        result = " | ".join(glosses[:3])
        if len(result) > 180:
            result = result[:177].rstrip(" ;,|") + "…"

        with self._cache_lock:
            if len(self._cache) >= self._max_cache:
                self._cache.clear()
            self._cache[w] = result
        return result

    def build_sentence_glossary(self, pali_sent: str) -> Dict[str, str]:
        if not self.enabled or not pali_sent:
            return {}
        glossary: Dict[str, str] = {}
        for tok in str(pali_sent).split():
            w = clean_pali_token(tok)
            if not w or len(w) < 2 or w.isdigit() or w in glossary:
                continue
            g = self.lookup_word(w)
            if g:
                glossary[w] = g
        return glossary


def normalize_words(text: str) -> List[str]:
    cleaned = str(text or "").lower().replace("ṁ", "ṃ")
    cleaned = re.sub(r"['’`]", "", cleaned)
    tokens = re.findall(r"[^\W_]+", cleaned, flags=re.UNICODE)
    return [t for t in tokens if t]


def strip_diacritics(text: str) -> str:
    return "".join(
        c for c in unicodedata.normalize("NFD", str(text or "")) if unicodedata.category(c) != "Mn"
    ).lower()


def clean_pali_span(pali_span: str) -> str:
    """Strip stray sentence punctuation/quotes from a Pāḷi phrase span."""
    s = str(pali_span or "").lower().replace("ṁ", "ṃ").strip()
    s = re.sub(r"[.,;:!?…\"'“”‘’()\[\]{}—–]+", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def sanitize_pairs(raw_pairs: Any) -> List[List[str]]:
    if not isinstance(raw_pairs, list):
        return []
    out: List[List[str]] = []
    for p in raw_pairs:
        if isinstance(p, (list, tuple)) and len(p) >= 1:
            t = str(p[0] or "").strip()
            pali = clean_pali_span(p[1]) if len(p) >= 2 and p[1] else ""
            if t:
                out.append([t, pali])
    return out


def compute_alignment_metrics(pali_sent: str, orig_trans: str, pairs: List[List[str]]) -> Dict[str, Any]:
    reconstructed = " ".join(p[0].strip() for p in pairs if p and p[0].strip())
    reconstructed = re.sub(r"\s+([,.;:!?])", r"\1", reconstructed).strip()

    orig_words = normalize_words(orig_trans)
    recon_words = normalize_words(reconstructed)
    exact_words_match = orig_words == recon_words

    pali_sent_words = [w for w in normalize_words(pali_sent) if not w.isdigit()]
    pali_norm = " ".join(strip_diacritics(w) for w in pali_sent_words)
    pali_tokens_total = 0
    pali_tokens_grounded = 0
    for _, pali_span in pairs:
        if not pali_span:
            continue
        for pw in normalize_words(pali_span):
            if not pw or pw.isdigit():
                continue
            pali_tokens_total += 1
            folded = strip_diacritics(pw)
            stem = folded[:-1] if len(folded) >= 5 else folded
            if folded in pali_norm or (len(stem) >= 4 and stem in pali_norm):
                pali_tokens_grounded += 1

    pali_grounded_pct = (
        100.0 if pali_tokens_total == 0 else round(100.0 * pali_tokens_grounded / pali_tokens_total, 1)
    )

    total_target_words = 0
    aligned_target_words = 0
    non_empty_pairs = 0
    bad_function_pairs: List[str] = []
    max_unaligned_run = 0
    cur_unaligned_run = 0

    for target_span, pali_span in pairs:
        words = normalize_words(target_span)
        total_target_words += len(words)
        p_clean = clean_pali_span(pali_span)
        if p_clean:
            aligned_target_words += len(words)
            non_empty_pairs += 1
            cur_unaligned_run = 0
            # Anti-zipping check: bare 1-word function word paired with a content Pāḷi word
            if len(words) == 1 and words[0] in STANDALONE_FUNCTION_WORDS:
                p_toks = [pt for pt in normalize_words(p_clean) if not pt.isdigit()]
                if any(len(pt) >= 4 and pt not in PALI_FUNCTION_TOKENS for pt in p_toks):
                    bad_function_pairs.append(f"'{target_span}' -> '{p_clean}'")
        else:
            cur_unaligned_run += len(words)
            if cur_unaligned_run > max_unaligned_run:
                max_unaligned_run = cur_unaligned_run

    coverage = (
        (1.0 if pairs else 0.0)
        if total_target_words == 0
        else round(aligned_target_words / total_target_words, 3)
    )

    bad_func_count = len(bad_function_pairs)
    zip_suspected = (
        bad_func_count >= 2
        or (non_empty_pairs >= 3 and bad_func_count / max(1, non_empty_pairs) > 0.20)
    )
    tail_collapse = (
        total_target_words >= 10
        and len(pali_sent_words) >= 6
        and non_empty_pairs >= 5
        and max_unaligned_run >= 8
    )

    passed = True
    error_reason = ""
    if not exact_words_match:
        passed = False
        error_reason = "Reconstructed target text did not match `trans` word-for-word."
    elif pali_grounded_pct < 65.0:
        passed = False
        error_reason = f"Pali grounding too low ({pali_grounded_pct}% < 65%). Use exact Pali words from `pali`."
    elif zip_suspected:
        passed = False
        sample_bad = ", ".join(bad_function_pairs[:4])
        error_reason = (
            f"Detected positional word-by-word zipping / bad function-word pairing ({sample_bad}). "
            "Pair natural multi-word phrases strictly by MEANING using `dpd_glossary`, never by word position!"
        )
    elif tail_collapse:
        passed = False
        error_reason = (
            f"Detected unaligned collapse ({max_unaligned_run} consecutive target words left unaligned while earlier words were zipped). "
            "Align the ENTIRE sentence by meaning using `dpd_glossary`."
        )

    return {
        "exact_words_match": exact_words_match,
        "pali_grounded_pct": pali_grounded_pct,
        "coverage": coverage,
        "bad_function_pairs": bad_func_count,
        "max_unaligned_run": max_unaligned_run,
        "passed": passed,
        "error_reason": error_reason,
    }


def render_inline_nissaya(pairs: List[List[str]]) -> str:
    out_parts: List[str] = []
    for target, pali in pairs:
        t = target.strip()
        p = pali.strip()
        if not t:
            continue
        if not p:
            out_parts.append(t)
            continue
        m = re.match(r"^(.*?)([,.;:!?…\"”’)\]]*)$", t, flags=re.DOTALL)
        body = m.group(1).rstrip() if m else t
        punct = m.group(2) if m else ""
        if body:
            out_parts.append(f"{body} ({p}){punct}")
        else:
            out_parts.append(t)
    return re.sub(r"\s+([,.;:!?])", r"\1", " ".join(out_parts))


def init_inline_nissaya_db(db_path: pathlib.Path) -> sqlite3.Connection:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path), timeout=30.0, check_same_thread=False)
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA synchronous = NORMAL;")
    conn.execute("PRAGMA temp_store = MEMORY;")
    conn.execute("PRAGMA busy_timeout = 10000;")
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS inline_nissaya_packs (
            book_code TEXT NOT NULL,
            chapter_index INTEGER NOT NULL,
            lang TEXT NOT NULL,
            source TEXT NOT NULL DEFAULT 'ai',
            model TEXT NOT NULL DEFAULT '',
            provider TEXT NOT NULL DEFAULT '',
            aligned_sentences INTEGER NOT NULL DEFAULT 0,
            total_sentences INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL,
            data_z BLOB NOT NULL,
            PRIMARY KEY (book_code, chapter_index, lang)
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_inline_nissaya_lang ON inline_nissaya_packs(lang, book_code)"
    )
    # Safe column migration if upgrading an older schema
    existing_cols = {
        row[1] for row in conn.execute("PRAGMA table_info(inline_nissaya_packs)").fetchall()
    }
    if "model" not in existing_cols:
        conn.execute("ALTER TABLE inline_nissaya_packs ADD COLUMN model TEXT NOT NULL DEFAULT ''")
    if "provider" not in existing_cols:
        conn.execute("ALTER TABLE inline_nissaya_packs ADD COLUMN provider TEXT NOT NULL DEFAULT ''")
    if "aligned_sentences" not in existing_cols:
        conn.execute("ALTER TABLE inline_nissaya_packs ADD COLUMN aligned_sentences INTEGER NOT NULL DEFAULT 0")
    if "total_sentences" not in existing_cols:
        conn.execute("ALTER TABLE inline_nissaya_packs ADD COLUMN total_sentences INTEGER NOT NULL DEFAULT 0")
    conn.commit()
    return conn


def read_existing_pack(
    conn: sqlite3.Connection, book_code: str, chapter_index: int, lang: str
) -> Optional[Dict[str, Any]]:
    row = conn.execute(
        """
        SELECT source, model, provider, aligned_sentences, total_sentences, updated_at, data_z
        FROM inline_nissaya_packs
        WHERE book_code = ? AND chapter_index = ? AND lang = ?
        LIMIT 1
        """,
        (book_code, chapter_index, lang),
    ).fetchone()
    if not row or not row[6]:
        return None
    if row[0] not in ("ai", "prebuilt"):
        return None
    try:
        parsed = json.loads(zlib.decompress(row[6]).decode("utf-8"))
        if not isinstance(parsed, dict):
            return None
        parsed["source"] = row[0]
        parsed["model"] = row[1] or parsed.get("model", "")
        parsed["provider"] = row[2] or parsed.get("provider", "")
        parsed["alignedSentences"] = int(row[3] or parsed.get("alignedSentences", 0))
        parsed["totalSentences"] = int(row[4] or parsed.get("totalSentences", 0))
        parsed["updatedAt"] = row[5] or parsed.get("updatedAt", "")
        return parsed
    except Exception:
        return None


def save_pack_to_db(
    conn: sqlite3.Connection,
    book_code: str,
    chapter_index: int,
    lang: str,
    pack: Dict[str, Any],
) -> None:
    paragraphs = pack.get("paragraphs", {})
    aligned_sentences = 0
    total_sentences = 0
    for sent_list in paragraphs.values():
        if not isinstance(sent_list, list):
            continue
        for item in sent_list:
            total_sentences += 1
            if isinstance(item, dict) and item.get("source") in ("ai", "prebuilt"):
                aligned_sentences += 1

    updated_at = pack.get("updatedAt") or datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    source = pack.get("source") or ("ai" if aligned_sentences > 0 else "unaligned")
    model = pack.get("model", "")
    provider = pack.get("provider", "")
    payload = {
        "source": source,
        "aligned": aligned_sentences > 0,
        "model": model,
        "provider": provider,
        "coverage": pack.get("coverage", 0.0),
        "alignedSentences": aligned_sentences,
        "totalSentences": total_sentences,
        "updatedAt": updated_at,
        "paragraphs": paragraphs,
    }
    data_z = zlib.compress(json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8"), level=9)
    conn.execute(
        """
        INSERT INTO inline_nissaya_packs (
            book_code, chapter_index, lang, source, model, provider,
            aligned_sentences, total_sentences, updated_at, data_z
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(book_code, chapter_index, lang) DO UPDATE SET
            source = excluded.source,
            model = excluded.model,
            provider = excluded.provider,
            aligned_sentences = excluded.aligned_sentences,
            total_sentences = excluded.total_sentences,
            updated_at = excluded.updated_at,
            data_z = excluded.data_z
        """,
        (
            book_code,
            chapter_index,
            lang,
            source,
            model,
            provider,
            aligned_sentences,
            total_sentences,
            updated_at,
            data_z,
        ),
    )
    conn.commit()


def _canonical_book_sort_key(book_code: str) -> Tuple[int, int, Tuple[Tuple[int, Any], ...]]:
    """Order books canonically: .mul (vin -> s01..s05 -> abh) -> .att -> .tik -> .nrf/other."""
    ext_rank = 3
    if book_code.endswith(".mul"):
        ext_rank = 0
    elif book_code.endswith(".att"):
        ext_rank = 1
    elif book_code.endswith(".tik"):
        ext_rank = 2

    pitaka_rank = 3
    if book_code.startswith("vin"):
        pitaka_rank = 0
    elif book_code.startswith("s"):
        pitaka_rank = 1
    elif book_code.startswith("abh"):
        pitaka_rank = 2

    natural_key = tuple((0, int(tok)) if tok.isdigit() else (1, tok) for tok in re.split(r"(\d+)", book_code))
    return (ext_rank, pitaka_rank, natural_key)


def list_target_chapters(
    db_dir: pathlib.Path,
    lang: str,
    books_filter: Optional[List[str]] = None,
    scope: Optional[str] = None,
    chapters_filter: Optional[List[int]] = None,
    preset_order: bool = True,
) -> List[Tuple[str, int]]:
    trans_path = db_dir / f"translation_{lang}.db"
    if not trans_path.exists():
        raise FileNotFoundError(f"Missing translation DB: {trans_path}")

    with sqlite3.connect(str(trans_path)) as ldb:
        rows = ldb.execute(
            "SELECT book_code, chapter_index FROM chapter_trans_pack ORDER BY book_code ASC, chapter_index ASC"
        ).fetchall()

    results: List[Tuple[str, int]] = []
    book_set = set(books_filter) if books_filter else None
    chap_set = set(chapters_filter) if chapters_filter is not None else None

    for bcode, cidx in rows:
        if book_set is not None and bcode not in book_set:
            continue
        if scope == "mula" and not bcode.endswith(".mul"):
            continue
        if scope == "att" and not bcode.endswith(".att"):
            continue
        if scope == "tik" and not bcode.endswith(".tik"):
            continue
        if chap_set is not None and int(cidx) not in chap_set:
            continue
        results.append((str(bcode), int(cidx)))

    if preset_order:
        results.sort(key=lambda pair: (_canonical_book_sort_key(pair[0]), pair[1]))

    return results


def load_chapter_sentences(
    db_dir: pathlib.Path,
    book_code: str,
    chapter_index: int,
    lang: str,
    para_start: Optional[int] = None,
    para_end: Optional[int] = None,
    dpd_lookup: Optional[DpdGlossaryLookup] = None,
) -> Dict[str, List[Dict[str, Any]]]:
    """Loads ALL translatable sentences of a chapter + DPD definitions for every Pāḷi word."""
    tipitaka_path = db_dir / "tipitaka.db"
    trans_path = db_dir / f"translation_{lang}.db"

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
        return {}

    with sqlite3.connect(str(trans_path)) as ldb:
        trow = ldb.execute(
            "SELECT data_z FROM chapter_trans_pack WHERE book_code = ? AND chapter_index = ? LIMIT 1",
            (book_code, chapter_index),
        ).fetchone()
    if not trow or not trow[0]:
        return {}

    dpd = dpd_lookup if dpd_lookup is not None else DpdGlossaryLookup(db_dir)

    pali_pack = json.loads(zlib.decompress(prow[0]))
    trans_pack = json.loads(zlib.decompress(trow[0]))

    pali_sents_by_para: Dict[int, Dict[int, str]] = {}
    pali_full_by_para: Dict[int, str] = {}
    for item in pali_pack:
        if not isinstance(item, list) or len(item) < 2:
            continue
        pi = int(item[0])
        sents = item[2] if len(item) > 2 and isinstance(item[2], list) else []
        smap = {
            int(s[0]): str(s[1]).strip()
            for s in sents
            if isinstance(s, list) and len(s) >= 2 and str(s[1]).strip()
        }
        pali_sents_by_para[pi] = smap
        pali_full_by_para[pi] = str(item[1]).strip() if item[1] else " ".join(smap.values())

    paragraphs: Dict[str, List[Dict[str, Any]]] = {}
    for item in trans_pack:
        if not isinstance(item, list) or len(item) < 3:
            continue
        pi = int(item[0])
        if para_start is not None and pi < para_start:
            continue
        if para_end is not None and pi > para_end:
            continue

        full_trans = str(item[2] or "").strip()
        tsents = item[3] if len(item) > 3 and isinstance(item[3], list) else []
        psmap = pali_sents_by_para.get(pi, {})
        pfull = pali_full_by_para.get(pi, "") or " ".join(psmap.values())

        sent_list: List[Dict[str, Any]] = []
        if tsents:
            for s in tsents:
                if not isinstance(s, list) or len(s) < 2:
                    continue
                lid = int(s[0])
                t_txt = str(s[1] or "").strip()
                if not t_txt:
                    continue
                p_txt = psmap.get(lid, "").strip() or pfull
                sent_list.append({
                    "id": f"p{pi}_l{lid}",
                    "para_index": pi,
                    "para_key": str(pi),
                    "line": lid,
                    "pali": p_txt,
                    "trans": t_txt,
                    "dpd_glossary": dpd.build_sentence_glossary(p_txt),
                })
        elif full_trans:
            sent_list.append({
                "id": f"p{pi}_l1",
                "para_index": pi,
                "para_key": str(pi),
                "line": 1,
                "pali": pfull,
                "trans": full_trans,
                "dpd_glossary": dpd.build_sentence_glossary(pfull),
            })

        if sent_list:
            paragraphs[str(pi)] = sent_list

    return paragraphs


def resolve_credentials(provider: str, explicit_key: Optional[str]) -> Tuple[str, str]:
    prov = (provider or DEFAULT_PROVIDER).strip().lower()
    if prov == "agy":
        return "agy", ""
    if explicit_key and explicit_key.strip():
        return prov, explicit_key.strip()

    gemini_key = os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY") or ""
    openrouter_key = os.environ.get("OPENROUTER_API_KEY") or ""
    openai_key = os.environ.get("OPENAI_API_KEY") or ""
    nvidia_key = os.environ.get("NVIDIA_API_KEY") or ""

    if prov in ("gemini", "vertex"):
        return prov, gemini_key.strip()
    if prov == "openrouter":
        return prov, openrouter_key.strip()
    if prov == "openai":
        return prov, openai_key.strip()
    if prov == "nvidia":
        return prov, nvidia_key.strip()
    if gemini_key:
        return "gemini", gemini_key.strip()
    if openrouter_key:
        return "openrouter", openrouter_key.strip()
    if openai_key:
        return "openai", openai_key.strip()
    return prov, ""


GEMINI_RESPONSE_SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "items": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "properties": {
                    "id": {"type": "STRING"},
                    "pairs": {
                        "type": "ARRAY",
                        "items": {
                            "type": "ARRAY",
                            "items": {"type": "STRING"},
                        },
                    },
                },
                "required": ["id", "pairs"],
            },
        }
    },
    "required": ["items"],
}

STRICT_JSON_SCHEMA = {
    "type": "object",
    "properties": {
        "items": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "pairs": {
                        "type": "array",
                        "items": {
                            "type": "array",
                            "items": {"type": "string"},
                        },
                    },
                },
                "required": ["id", "pairs"],
                "additionalProperties": False,
            },
        }
    },
    "required": ["items"],
    "additionalProperties": False,
}

AGY_JSON_SCHEMA = {
    "type": "object",
    "properties": {
        "items": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "pairs": {
                        "type": "array",
                        "items": {
                            "type": "array",
                            "items": {"type": "string"},
                        },
                    },
                },
                "required": ["id", "pairs"],
            },
        }
    },
    "required": ["items"],
}

STRICT_JSON_SCHEMA = {
    "type": "object",
    "properties": {
        "items": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "pairs": {
                        "type": "array",
                        "items": {
                            "type": "array",
                            "items": {"type": "string"},
                        },
                    },
                },
                "required": ["id", "pairs"],
                "additionalProperties": False,
            },
        }
    },
    "required": ["items"],
    "additionalProperties": False,
}


def resolve_agy_binary() -> str:
    found = shutil.which("agy")
    if found:
        return found
    fallback = pathlib.Path.home() / ".local" / "bin" / "agy"
    if fallback.exists() and os.access(fallback, os.X_OK):
        return str(fallback)
    return ""


def _parse_agy_cli_output(stdout: str) -> Tuple[List[Dict[str, Any]], Dict[str, int]]:
    raw_text = str(stdout or "").strip()
    if not raw_text:
        return [], {"prompt_tokens": 0, "completion_tokens": 0}

    try:
        envelope = json.loads(raw_text)
    except json.JSONDecodeError:
        first_brace = raw_text.find("{")
        last_brace = raw_text.rfind("}")
        if first_brace != -1 and last_brace > first_brace:
            envelope = json.loads(raw_text[first_brace : last_brace + 1])
        else:
            raise
    if not isinstance(envelope, dict):
        return [], {"prompt_tokens": 0, "completion_tokens": 0}

    status = str(envelope.get("status") or "").strip().upper()
    if status and status not in ("SUCCESS", "OK", "COMPLETED"):
        err_msg = envelope.get("error") or envelope.get("message") or envelope.get("response") or raw_text[:300]
        raise RuntimeError(f"agy CLI returned status={status}: {err_msg}")

    u = envelope.get("usage") if isinstance(envelope.get("usage"), dict) else {}
    usage = {
        "prompt_tokens": int(u.get("input_tokens") or u.get("prompt_tokens") or 0),
        "completion_tokens": int(u.get("output_tokens") or u.get("completion_tokens") or 0),
    }

    parsed: Any = None
    if isinstance(envelope.get("structured_output"), dict) and "items" in envelope["structured_output"]:
        parsed = envelope["structured_output"]
    else:
        for field in ("response", "result", "text"):
            val = envelope.get(field)
            if isinstance(val, dict):
                parsed = val
                break
            if isinstance(val, str) and val.strip():
                parsed = _parse_json_response(val)
                break
        if parsed is None and "items" in envelope:
            parsed = envelope

    if isinstance(parsed, list):
        items = parsed
    elif isinstance(parsed, dict):
        items = parsed.get("items")
        if not isinstance(items, list):
            items = next(
                (v for v in parsed.values() if isinstance(v, list) and (not v or isinstance(v[0], dict))),
                [],
            )
    else:
        items = []
    return (items if isinstance(items, list) else []), usage


def is_gemma_model(model: str) -> bool:
    return "gemma" in str(model or "").lower()


def _parse_json_response(text: str) -> Dict[str, Any]:
    s = str(text or "").strip()
    s = re.sub(r"<think>[\s\S]*?</think>", "", s, flags=re.IGNORECASE).strip()
    if not s:
        return {}
    if s.startswith("{"):
        try:
            return json.loads(s)
        except json.JSONDecodeError:
            pass
    # Extract fenced JSON block if present anywhere in output (common with Gemma)
    fence_match = re.search(r"```(?:json)?\s*([\s\S]*?)\s*```", s, flags=re.IGNORECASE)
    if fence_match:
        s = fence_match.group(1).strip()
    # Extract outermost JSON object if surrounded by prose
    if not s.startswith("{"):
        first_brace = s.find("{")
        last_brace = s.rfind("}")
        if first_brace != -1 and last_brace > first_brace:
            s = s[first_brace : last_brace + 1].strip()
    try:
        return json.loads(s)
    except json.JSONDecodeError:
        # Recover common minor LLM JSON glitches (trailing commas before } or ])
        cleaned = re.sub(r",\s*([}\]])", r"\1", s)
        return json.loads(cleaned)


class SafetyBlockError(Exception):
    """Raised when an LLM provider refuses/blocks a prompt or response due to safety filters."""


GEMINI_SAFETY_SETTINGS: List[Dict[str, str]] = [
    {"category": "HARM_CATEGORY_HARASSMENT", "threshold": "BLOCK_NONE"},
    {"category": "HARM_CATEGORY_HATE_SPEECH", "threshold": "BLOCK_NONE"},
    {"category": "HARM_CATEGORY_SEXUALLY_EXPLICIT", "threshold": "BLOCK_NONE"},
    {"category": "HARM_CATEGORY_DANGEROUS_CONTENT", "threshold": "BLOCK_NONE"},
]


def call_llm_batch(
    provider: str,
    api_key: str,
    model: str,
    payload: List[Dict[str, Any]],
    system_prompt: str = SYSTEM_PROMPT,
    max_retries: int = 3,
    timeout: int = 120,
    base_url: str = "",
    effort: str = "",
) -> Tuple[List[Dict[str, Any]], Dict[str, int]]:
    last_err: Optional[Exception] = None
    for attempt in range(max_retries + 1):
        try:
            return _call_llm_batch_once(
                provider, api_key, model, payload, system_prompt, timeout, base_url=base_url, effort=effort
            )
        except urllib.error.HTTPError as e:
            err_body = (e.read().decode("utf-8", errors="replace")[:400] if getattr(e, "fp", None) is not None else str(e.reason or ""))
            last_err = RuntimeError(f"HTTP {e.code} from {provider} ({model}): {err_body}")
            if e.code in (429, 500, 502, 503, 504, 520, 522, 524) and attempt < max_retries:
                time.sleep(1.5 * (2 ** attempt))
                continue
            raise last_err from e
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as e:
            last_err = e
            if attempt < max_retries:
                time.sleep(1.5 * (2 ** attempt))
                continue
            raise
        except RuntimeError as e:
            last_err = e
            if provider == "agy" and attempt < max_retries:
                time.sleep(1.5 * (2 ** attempt))
                continue
            raise
    raise last_err or RuntimeError("LLM call failed")


def _call_agy_batch_once(
    model: str,
    user_json: str,
    system_prompt: str,
    timeout: int,
    effort: str = "low",
) -> Tuple[List[Dict[str, Any]], Dict[str, int]]:
    agy_bin = resolve_agy_binary()
    if not agy_bin:
        raise RuntimeError("agy CLI not found in PATH or ~/.local/bin/agy")

    combined_prompt = (
        f"{system_prompt}\n\n"
        f"INPUT JSON:\n{user_json}\n\n"
        f"Return ONLY valid JSON matching the schema. Do NOT call any tools."
    )
    cmd = [
        agy_bin,
        "--disable-slash-commands",
        "--output-format", "json",
        "--json-schema", json.dumps(AGY_JSON_SCHEMA, separators=(",", ":")),
    ]
    if effort:
        cmd.extend(["--effort", effort])
    if model and model not in ("default", "agy-default", "agy-cli"):
        cmd.extend(["--model", model])
    if timeout and timeout > 0:
        cmd.extend(["--print-timeout", f"{int(timeout)}s"])
    cmd.extend(["-p", combined_prompt])

    with tempfile.TemporaryDirectory(prefix="agy_inline_nissaya_") as empty_cwd:
        try:
            proc = subprocess.run(
                cmd,
                cwd=empty_cwd,
                capture_output=True,
                text=True,
                timeout=max(30, int(timeout) + 15),
            )
        except subprocess.TimeoutExpired as exc:
            raise TimeoutError(f"agy CLI timed out after {timeout}s") from exc

    if proc.returncode != 0:
        err_snip = (proc.stderr or proc.stdout or "").strip()[:400]
        raise RuntimeError(f"agy CLI exited with code {proc.returncode}: {err_snip}")

    return _parse_agy_cli_output(proc.stdout)


class _StdlibWebSocket:
    """Minimal RFC 6455 TLS WebSocket client using only Python stdlib."""

    def __init__(self, sock: socket.socket) -> None:
        self.sock = sock
        self._buf = bytearray()

    @classmethod
    def connect(cls, host: str, port: int, path: str, timeout: float = 120.0) -> "_StdlibWebSocket":
        raw = socket.create_connection((host, port), timeout=timeout)
        ctx = ssl.create_default_context()
        tls = ctx.wrap_socket(raw, server_hostname=host)
        tls.settimeout(timeout)
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        req = (
            f"GET {path} HTTP/1.1\r\n"
            f"Host: {host}\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            "Sec-WebSocket-Version: 13\r\n"
            "\r\n"
        )
        tls.sendall(req.encode("ascii"))
        buf = bytearray()
        while b"\r\n\r\n" not in buf:
            chunk = tls.recv(4096)
            if not chunk:
                tls.close()
                raise RuntimeError("WebSocket handshake failed: connection closed")
            buf.extend(chunk)
        header_end = buf.index(b"\r\n\r\n") + 4
        header_text = buf[:header_end].decode("utf-8", errors="replace")
        status_line = header_text.split("\r\n", 1)[0]
        if "101" not in status_line:
            tls.close()
            raise RuntimeError(f"WebSocket handshake rejected: {status_line}")
        ws = cls(tls)
        if len(buf) > header_end:
            ws._buf.extend(buf[header_end:])
        return ws

    def _recv_exact(self, n: int) -> bytes:
        while len(self._buf) < n:
            chunk = self.sock.recv(max(4096, n - len(self._buf)))
            if not chunk:
                raise RuntimeError("WebSocket connection closed unexpectedly")
            self._buf.extend(chunk)
        out = bytes(self._buf[:n])
        del self._buf[:n]
        return out

    def _send_frame(self, opcode: int, data: bytes) -> None:
        header = bytearray([0x80 | (opcode & 0x0F)])
        length = len(data)
        if length < 126:
            header.append(0x80 | length)
        elif length < 65536:
            header.append(0x80 | 126)
            header.extend(struct.pack("!H", length))
        else:
            header.append(0x80 | 127)
            header.extend(struct.pack("!Q", length))
        mask = os.urandom(4)
        header.extend(mask)
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(data))
        self.sock.sendall(bytes(header) + masked)

    def send_text(self, text: str) -> None:
        self._send_frame(0x1, text.encode("utf-8"))

    def recv_message(self) -> str:
        fragments: List[bytes] = []
        while True:
            b1, b2 = self._recv_exact(2)
            fin = (b1 >> 7) & 1
            opcode = b1 & 0x0F
            masked = (b2 >> 7) & 1
            length = b2 & 0x7F
            if length == 126:
                (length,) = struct.unpack("!H", self._recv_exact(2))
            elif length == 127:
                (length,) = struct.unpack("!Q", self._recv_exact(8))
            mask_key = self._recv_exact(4) if masked else b""
            payload = self._recv_exact(length)
            if masked:
                payload = bytes(b ^ mask_key[i % 4] for i, b in enumerate(payload))

            if opcode == 0x8:  # CLOSE
                code = struct.unpack("!H", payload[:2])[0] if len(payload) >= 2 else 1000
                reason = payload[2:].decode("utf-8", errors="replace") if len(payload) > 2 else ""
                raise RuntimeError(f"WebSocket closed ({code}): {reason}")
            if opcode == 0x9:  # PING -> PONG
                self._send_frame(0xA, payload)
                continue
            if opcode == 0xA:  # PONG
                continue
            if opcode in (0x1, 0x2, 0x0):
                fragments.append(payload)
                if fin:
                    return b"".join(fragments).decode("utf-8", errors="replace")

    def close(self) -> None:
        try:
            self._send_frame(0x8, struct.pack("!H", 1000))
        except Exception:
            pass
        try:
            self.sock.close()
        except Exception:
            pass


LIVE_TOOL_SCHEMA: Dict[str, Any] = {
    "type": "OBJECT",
    "properties": {
        "items": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "properties": {
                    "id": {"type": "STRING"},
                    "pairs": {
                        "type": "ARRAY",
                        "items": {
                            "type": "OBJECT",
                            "properties": {
                                "trans": {"type": "STRING"},
                                "pali": {"type": "STRING"},
                            },
                            "required": ["trans", "pali"],
                        },
                    },
                },
                "required": ["id", "pairs"],
            },
        }
    },
    "required": ["items"],
}

STRICT_JSON_SCHEMA = {
    "type": "object",
    "properties": {
        "items": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "pairs": {
                        "type": "array",
                        "items": {
                            "type": "array",
                            "items": {"type": "string"},
                        },
                    },
                },
                "required": ["id", "pairs"],
                "additionalProperties": False,
            },
        }
    },
    "required": ["items"],
    "additionalProperties": False,
}


LIVE_SYSTEM_PROMPT = """You are a scholarly Pali-to-Translation phrase aligner for the Chattha Sangayana Tipitaka.
For each input item:
1. Segment `Translation` into natural, meaningful short phrases (1-7 words each) in exact order. Joining all `trans` phrases in order MUST reconstruct `Translation` verbatim without adding, omitting, or reordering words or punctuation.
2. Align each phrase by meaning using `Glossary` (never blindly zip by word position).
3. Never pair a standalone article, auxiliary, or bare preposition ("The", "a", "who", "has", "from", "is", "at") with a Pali content noun/verb; keep it attached to its noun/verb phrase.
4. Omit untranslated Pali discourse particles (e.g. `khalu`, `bho`, `kho`, `ti`, `ca`) instead of forcing them onto unrelated words.
5. Pair unmatched bridging words or section numbers with "".
6. Copy every non-empty `pali` span verbatim in lowercase Roman Pali from `Pali` without punctuation or quotes.

Always respond by calling the submit_alignments tool with all items in order (each item has id and pairs of {trans, pali})."""

LIVE_REPAIR_SYSTEM_PROMPT = """You are repairing failed Pali-to-Translation phrase alignments for the Chattha Sangayana Tipitaka.
For each input item, fix `Previous error`:
1. Concatenating all `trans` phrases in order MUST match `Translation` verbatim.
2. Match each phrase strictly by meaning using `Glossary` (never zip by position or pair bare function words with Pali content words).
3. Copy every non-empty `pali` span verbatim in lowercase from `Pali` without punctuation/quotes; omit untranslated Pali particles.

Always respond by calling the submit_alignments tool with all repaired items in order."""


def _format_live_user_prompt(payload: List[Dict[str, Any]], is_repair: bool = False) -> str:
    header = (
        "Please repair these alignments and call submit_alignments for every item:"
        if is_repair
        else "Please align each Pali sentence with its translation and call submit_alignments for every item:"
    )
    lines: List[str] = [header]
    for idx, item in enumerate(payload, start=1):
        item_id = str(item.get("id", f"item_{idx}"))
        pali = str(item.get("pali", ""))
        trans = str(item.get("trans", ""))
        lines.append(f'\nItem {idx} (id="{item_id}"):')
        lines.append(f"Pali: {pali}")
        lines.append(f"Translation: {trans}")
        glossary = item.get("dpd_glossary")
        if isinstance(glossary, dict) and glossary:
            g_parts = [f"{k}={str(v)[:80]}" for k, v in glossary.items()]
            lines.append("Glossary: " + "; ".join(g_parts))
        if is_repair:
            if item.get("previous_error"):
                lines.append(f"Previous error: {item['previous_error']}")
            if item.get("previous_pairs") is not None:
                lines.append(f"Previous pairs: {json.dumps(item['previous_pairs'], ensure_ascii=False)}")
    return "\n".join(lines)


def _normalize_live_items(
    items: List[Any],
    payload: Optional[List[Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    """Convert Live tool-call items ({trans, pali} or [trans, pali]) into [[trans, pali], ...]."""
    out: List[Dict[str, Any]] = []
    for idx, it in enumerate(items):
        if not isinstance(it, dict):
            continue
        raw_pairs = it.get("pairs")
        if not isinstance(raw_pairs, list):
            continue
        norm_pairs: List[List[str]] = []
        for p in raw_pairs:
            if isinstance(p, dict):
                norm_pairs.append([str(p.get("trans", "")), str(p.get("pali", ""))])
            elif isinstance(p, (list, tuple)) and len(p) >= 2:
                norm_pairs.append([str(p[0]), str(p[1])])
        item_id = str(it.get("id", "")).strip()
        if not item_id and payload is not None and len(items) == len(payload):
            item_id = str(payload[idx].get("id", ""))
        out.append({"id": item_id, "pairs": norm_pairs})
    return out


def _call_gemini_live_once(
    api_key: str,
    model: str,
    payload: List[Dict[str, Any]],
    system_prompt: str,
    timeout: int,
) -> Tuple[List[Dict[str, Any]], Dict[str, int]]:
    """Call Gemini Multimodal Live API (BidiGenerateContent) over WebSocket."""
    host = "generativelanguage.googleapis.com"
    path = (
        "/ws/google.ai.generativelanguage.v1beta.GenerativeService"
        f".BidiGenerateContent?key={urllib.parse.quote(api_key, safe='')}"
    )
    user_json = json.dumps(payload, ensure_ascii=False)
    is_repair = system_prompt == REPAIR_SYSTEM_PROMPT
    if is_repair:
        live_system_prompt = LIVE_REPAIR_SYSTEM_PROMPT
    elif system_prompt == SYSTEM_PROMPT:
        live_system_prompt = LIVE_SYSTEM_PROMPT
    else:
        live_system_prompt = system_prompt + "\n\nAlways respond by calling the submit_alignments tool with all items."
    live_user_prompt = _format_live_user_prompt(payload, is_repair=is_repair)
    ws = _StdlibWebSocket.connect(host, 443, path, timeout=float(timeout))
    try:
        setup_msg = {
            "setup": {
                "model": f"models/{model}",
                "generationConfig": {
                    "responseModalities": ["AUDIO"],
                },
                "systemInstruction": {
                    "parts": [{"text": live_system_prompt}],
                },
                "tools": [
                    {
                        "functionDeclarations": [
                            {
                                "name": "submit_alignments",
                                "description": "Submit the completed Pali-to-Translation phrase alignments for all input sentences.",
                                "behavior": "BLOCKING",
                                "parameters": LIVE_TOOL_SCHEMA,
                            }
                        ]
                    }
                ],
                "outputAudioTranscription": {},
            }
        }
        ws.send_text(json.dumps(setup_msg, ensure_ascii=False))

        while True:
            msg = json.loads(ws.recv_message())
            if "setupComplete" in msg:
                break

        client_msg = {
            "realtimeInput": {
                "text": live_user_prompt,
            }
        }
        ws.send_text(json.dumps(client_msg, ensure_ascii=False))

        text_chunks: List[str] = []
        transcript_chunks: List[str] = []
        seen_events: List[str] = []
        last_usage_raw: Dict[str, Any] = {}
        usage: Dict[str, int] = {"prompt_tokens": 0, "completion_tokens": 0}
        while True:
            msg = json.loads(ws.recv_message())
            if len(seen_events) < 20:
                ev_desc = ",".join(sorted(msg.keys()))
                sc_dbg = msg.get("serverContent")
                if isinstance(sc_dbg, dict):
                    ev_desc += f"[sc:{','.join(sorted(sc_dbg.keys()))}]"
                seen_events.append(ev_desc)
            if "error" in msg:
                raise RuntimeError(f"Gemini Live API error: {msg['error']}")
            um = msg.get("usageMetadata")
            if isinstance(um, dict):
                last_usage_raw = um
                usage["prompt_tokens"] = int(um.get("promptTokenCount", usage["prompt_tokens"]) or 0)
                usage["completion_tokens"] = int(
                    um.get("responseTokenCount", um.get("candidatesTokenCount", usage["completion_tokens"])) or 0
                )
            tc = msg.get("toolCall")
            if isinstance(tc, dict):
                for fc in tc.get("functionCalls") or []:
                    if isinstance(fc, dict) and fc.get("name") == "submit_alignments":
                        args = fc.get("args")
                        if isinstance(args, str):
                            args = _parse_json_response(args)
                        if isinstance(args, dict) and isinstance(args.get("items"), list):
                            return _normalize_live_items(args["items"], payload=payload), usage
            sc = msg.get("serverContent")
            if isinstance(sc, dict):
                mt = sc.get("modelTurn")
                if isinstance(mt, dict):
                    for part in mt.get("parts") or []:
                        if not isinstance(part, dict):
                            continue
                        fc_part = part.get("functionCall")
                        if isinstance(fc_part, dict) and fc_part.get("name") == "submit_alignments":
                            args = fc_part.get("args")
                            if isinstance(args, str):
                                args = _parse_json_response(args)
                            if isinstance(args, dict) and isinstance(args.get("items"), list):
                                return _normalize_live_items(args["items"], payload=payload), usage
                        if isinstance(part.get("text"), str) and not part.get("thought"):
                            text_chunks.append(part["text"])
                ot = sc.get("outputTranscription")
                if isinstance(ot, dict) and isinstance(ot.get("text"), str):
                    transcript_chunks.append(ot["text"])
                if sc.get("turnComplete") and sc.get("interactionStatus") != "IN_PROGRESS":
                    break

        raw_text = "".join(text_chunks).strip() or "".join(transcript_chunks).strip()
        if not raw_text:
            raise RuntimeError(
                "Gemini Live API returned neither submit_alignments toolCall nor text "
                f"(usage={last_usage_raw}, events={seen_events})"
            )
        parsed = _parse_json_response(raw_text)
        items = parsed.get("items", []) if isinstance(parsed, dict) else []
        return (_normalize_live_items(items, payload=payload) if isinstance(items, list) else []), usage
    finally:
        ws.close()


def _call_llm_batch_once(
    provider: str,
    api_key: str,
    model: str,
    payload: List[Dict[str, Any]],
    system_prompt: str,
    timeout: int,
    base_url: str = "",
    effort: str = "",
) -> Tuple[List[Dict[str, Any]], Dict[str, int]]:
    user_json = json.dumps(payload, ensure_ascii=False)
    if provider == "agy":
        return _call_agy_batch_once(
            model=model,
            user_json=user_json,
            system_prompt=system_prompt,
            timeout=timeout,
            effort=effort or "low",
        )
    gemma = is_gemma_model(model)

    if provider == "nvidia":
        return _call_nvidia_batch_once(
            api_key=api_key,
            model=model,
            payload=payload,
            system_prompt=system_prompt,
            timeout=timeout,
            base_url=base_url,
            effort=effort or "low",
        )

    if provider in ("gemini", "vertex") and not base_url:
        if provider == "gemini" and is_live_model(model):
            return _call_gemini_live_once(
                api_key=api_key,
                model=model,
                payload=payload,
                system_prompt=system_prompt,
                timeout=timeout,
            )
        if provider == "vertex":
            url = f"https://aiplatform.googleapis.com/v1beta1/publishers/google/models/{model}:generateContent"
        else:
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"

        if gemma:
            # Gemma models on Gemini API do not accept systemInstruction or responseMimeType JSON mode
            combined_prompt = f"{system_prompt}\n\nINPUT JSON:\n{user_json}\n\nOUTPUT ONLY VALID JSON:"
            body: Dict[str, Any] = {
                "contents": [{"role": "user", "parts": [{"text": combined_prompt}]}],
                "safetySettings": GEMINI_SAFETY_SETTINGS,
                "generationConfig": {
                    "temperature": 0.1,
                    "maxOutputTokens": 8192,
                },
            }
        else:
            # Do NOT pass thinkingBudget: 0 (Gemini 3+ Flash-Lite rejects it with HTTP 400).
            # Enforce responseSchema so Gemini grammar guarantees syntactically valid JSON.
            body = {
                "systemInstruction": {"parts": [{"text": system_prompt}]},
                "contents": [{"role": "user", "parts": [{"text": user_json}]}],
                "safetySettings": GEMINI_SAFETY_SETTINGS,
                "generationConfig": {
                    "temperature": 0.1,
                    "maxOutputTokens": 8192,
                    "responseMimeType": "application/json",
                    "responseSchema": GEMINI_RESPONSE_SCHEMA,
                },
            }
        req = urllib.request.Request(
            url,
            data=json.dumps(body).encode("utf-8"),
            headers={"Content-Type": "application/json", "x-goog-api-key": api_key},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = json.loads(resp.read().decode("utf-8"))

        prompt_feedback = raw.get("promptFeedback") or {}
        block_reason = prompt_feedback.get("blockReason")
        candidates = raw.get("candidates") or []
        if block_reason and not candidates:
            raise SafetyBlockError(f"Gemini prompt blocked: {block_reason}")
        first_cand = candidates[0] if candidates and isinstance(candidates[0], dict) else {}
        finish_reason = str(first_cand.get("finishReason") or "").upper()
        parts = (first_cand.get("content") or {}).get("parts") or []
        text = "".join(p.get("text", "") for p in parts if isinstance(p, dict) and not p.get("thought"))
        if not text.strip() and (
            finish_reason in ("SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "RECITATION", "IMAGE_SAFETY")
            or block_reason
        ):
            raise SafetyBlockError(f"Gemini response blocked ({finish_reason or block_reason})")
        parsed = _parse_json_response(text)
        u = raw.get("usageMetadata", {})
        usage = {
            "prompt_tokens": int(u.get("promptTokenCount", 0) or 0),
            "completion_tokens": int(u.get("candidatesTokenCount", 0) or 0),
        }
        items = parsed.get("items", []) if isinstance(parsed, dict) else []
        return (items if isinstance(items, list) else []), usage

    resolved_base = (
        base_url.rstrip("/")
        if base_url
        else ("https://openrouter.ai/api/v1" if provider == "openrouter" else "https://api.openai.com/v1")
    )
    neutrino = is_neutrino_model(model)
    max_tokens = (24576 if effort in ("high", "xhigh", "max") else 16384) if neutrino else 8192
    body: Dict[str, Any] = {
        "model": model,
        "temperature": 0.1,
        "max_tokens": max_tokens,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_json},
        ],
    }
    if neutrino:
        n_effort = _normalize_neutrino_reasoning_effort(effort)
        body["reasoning_effort"] = n_effort
        if n_effort == "none":
            body["enable_thinking"] = False
        body["stream"] = True
    elif base_url and effort:
        ctk: Dict[str, Any] = {"reasoning_effort": effort}
        if effort == "off":
            ctk["enable_thinking"] = False
        body["chat_template_kwargs"] = ctk
    if not gemma and not neutrino:
        if base_url:
            body["response_format"] = {
                "type": "json_schema",
                "json_schema": {
                    "name": "inline_nissaya",
                    "strict": True,
                    "schema": AGY_JSON_SCHEMA,
                },
            }
        else:
            body["response_format"] = {"type": "json_object"}

    headers = {"Content-Type": "application/json"}
    if neutrino:
        headers["Accept"] = "text/event-stream"
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    req = urllib.request.Request(
        f"{resolved_base}/chat/completions",
        data=json.dumps(body).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        ctype = (resp.headers.get("Content-Type") or "").lower()
        if "text/event-stream" in ctype:
            content, usage = _parse_sse_chat_completion(resp)
            parsed = _parse_json_response(content)
        else:
            raw = json.loads(resp.read().decode("utf-8"))
            choices = raw.get("choices") or []
            first_choice = choices[0] if choices and isinstance(choices[0], dict) else {}
            finish_reason = str(first_choice.get("finish_reason") or "").lower()
            content = (first_choice.get("message") or {}).get("content") or ""
            if not content.strip() and finish_reason in ("content_filter", "safety"):
                raise SafetyBlockError(f"{provider} response blocked ({finish_reason})")
            parsed = _parse_json_response(content)
            u = raw.get("usage", {})
            usage = {
                "prompt_tokens": int(u.get("prompt_tokens", 0) or 0),
                "completion_tokens": int(u.get("completion_tokens", 0) or 0),
            }
    if isinstance(parsed, list):
        items = parsed
    elif isinstance(parsed, dict):
        items = parsed.get("items")
        if not isinstance(items, list):
            items = next(
                (v for v in parsed.values() if isinstance(v, list) and (not v or isinstance(v[0], dict))),
                [],
            )
    else:
        items = []
    return (items if isinstance(items, list) else []), usage


def _call_batch_resilient(
    caller: Callable[..., Tuple[List[Dict[str, Any]], Dict[str, int]]],
    provider: str,
    api_key: str,
    model: str,
    payload: List[Dict[str, Any]],
    system_prompt: str,
    max_retries: int,
    base_url: str = "",
    effort: str = "",
    timeout: int = 120,
) -> Tuple[List[Dict[str, Any]], Dict[str, int]]:
    """Calls caller on payload; if JSON decoding fails on a multi-sentence batch, bisects and retries halves."""
    call_kwargs: Dict[str, Any] = {
        "provider": provider,
        "api_key": api_key,
        "model": model,
        "payload": payload,
        "system_prompt": system_prompt,
        "max_retries": max_retries,
    }
    if base_url:
        call_kwargs["base_url"] = base_url
    if effort:
        call_kwargs["effort"] = effort
    if timeout and timeout != 120:
        call_kwargs["timeout"] = timeout

    try:
        return caller(**call_kwargs)
    except (json.JSONDecodeError, SafetyBlockError) as exc:
        if len(payload) > 1:
            mid = len(payload) // 2
            left_items, left_u = _call_batch_resilient(
                caller,
                provider,
                api_key,
                model,
                payload[:mid],
                system_prompt,
                max_retries,
                base_url=base_url,
                effort=effort,
                timeout=timeout,
            )
            right_items, right_u = _call_batch_resilient(
                caller,
                provider,
                api_key,
                model,
                payload[mid:],
                system_prompt,
                max_retries,
                base_url=base_url,
                effort=effort,
                timeout=timeout,
            )
            return left_items + right_items, {
                "prompt_tokens": left_u.get("prompt_tokens", 0) + right_u.get("prompt_tokens", 0),
                "completion_tokens": left_u.get("completion_tokens", 0) + right_u.get("completion_tokens", 0),
            }
        sid = payload[0].get("id", "?") if payload else "?"
        kind = "Safety-blocked" if isinstance(exc, SafetyBlockError) else "JSON parse failed"
        print(f"    [warn] {kind} on single sentence {sid}: {exc}", file=sys.stderr)
        return [], {"prompt_tokens": 0, "completion_tokens": 0}


def call_gemini_rotated(
    rotator: KeyRotator,
    pool: ModelPool,
    provider: str,
    payload: List[Dict[str, Any]],
    system_prompt: str = SYSTEM_PROMPT,
    timeout: int = 120,
    log_dir: Optional[pathlib.Path] = None,
    book_code: str = "",
    chapter_index: int = 0,
    used_model_out: Optional[List[str]] = None,
    once_fn: Optional[Callable[..., Tuple[List[Dict[str, Any]], Dict[str, int]]]] = None,
    retry_sleep: float = 20.0,
    wait_for_rpd_reset: bool = False,
) -> Tuple[List[Dict[str, Any]], Dict[str, int]]:
    """
    Rotated, RPM/TPM/RPD-throttled Gemini/Vertex caller:
    rotates across all live models in `pool` AND all live keys in `rotator`.
    """
    user_json = json.dumps(payload, ensure_ascii=False)
    est_tokens = estimate_tokens(user_json) + estimate_tokens(system_prompt)
    call_fn = once_fn or _call_llm_batch_once

    attempt = 0
    last_err = ""
    last_logged_err = ""
    while attempt < 15:
        attempt += 1
        try:
            key, cur_model = rotator.acquire_from_pool(pool, est_tokens)
        except AllKeysExhaustedError:
            if wait_for_rpd_reset and rotator.remaining_key_count() > 0:
                sleep_s = _seconds_until_pt_midnight() + 30.0
                msg = (
                    f"[Quota] Daily free-tier RPD exhausted across all models. "
                    f"Sleeping {sleep_s / 3600:.2f}h until midnight PT reset..."
                )
                print(msg, file=sys.stderr)
                send_telegram(f"<b>build_inline_nissaya_db paused</b>\n{msg}")
                time.sleep(sleep_s)
                rotator.reset_429_state()
                pool.reset_all()
                attempt = 0
                continue
            raise

        try:
            items, usage = call_fn(
                provider=provider,
                api_key=key,
                model=cur_model,
                payload=payload,
                system_prompt=system_prompt,
                timeout=timeout,
            )
            rotator.record_result(key, success=True, model=cur_model)
            if used_model_out is not None:
                used_model_out.append(cur_model)
            if log_dir is not None:
                try:
                    log_dir.mkdir(parents=True, exist_ok=True)
                    ts = int(time.time() * 1000)
                    lp = log_dir / f"{book_code}_ch{chapter_index}_{cur_model}_{ts}.json"
                    lp.write_text(
                        json.dumps({"model": cur_model, "items": items, "usage": usage}, ensure_ascii=False),
                        encoding="utf-8",
                    )
                except Exception:
                    pass
            return items, usage
        except json.JSONDecodeError:
            rotator.record_result(key, success=False, error="JSONDecodeError", model=cur_model)
            raise
        except SafetyBlockError:
            raise
        except urllib.error.HTTPError as e:
            err_body = (e.read().decode("utf-8", errors="replace")[:400] if getattr(e, "fp", None) is not None else str(e.reason or ""))
            err_msg = f"HTTP {e.code}: {err_body}"
            last_err = err_msg
            rotator.record_result(key, success=False, error=err_msg, model=cur_model)
            upper_err = err_msg.upper()
            if e.code == 429 or "RESOURCE_EXHAUSTED" in upper_err or "RATE_LIMIT" in upper_err:
                if rotator.mark_429(key, cur_model):
                    attempt = 0
                elif retry_sleep > 0:
                    time.sleep(min(retry_sleep, 5.0))
                continue
            if last_err != last_logged_err:
                print(f"[Gemini] {cur_model} attempt {attempt} failed: {last_err}", file=sys.stderr)
                last_logged_err = last_err
            if e.code in (400, 401, 403) and any(
                t in upper_err
                for t in ("API_KEY_INVALID", "UNAUTHENTICATED", "PERMISSION_DENIED", "KEY_EXPIRED", "INVALID_API_KEY")
            ):
                rotator.remove(key, reason=err_msg, model=cur_model)
                if retry_sleep > 0:
                    time.sleep(min(retry_sleep, 5.0))
                continue
            if retry_sleep > 0:
                time.sleep(min(retry_sleep, 2.0 * attempt))
            continue
        except (NameError, AttributeError, TypeError) as exc:
            rotator.record_result(key, success=False, error=f"{type(exc).__name__}: {exc}", model=cur_model)
            raise
        except Exception as exc:
            err_str = f"{type(exc).__name__}: {exc}"
            last_err = err_str
            rotator.record_result(key, success=False, error=err_str, model=cur_model)
            upper_err = err_str.upper()
            if "429" in err_str or "RESOURCE_EXHAUSTED" in upper_err or "RATE_LIMIT" in upper_err:
                if rotator.mark_429(key, cur_model):
                    attempt = 0
                elif retry_sleep > 0:
                    time.sleep(min(retry_sleep, 5.0))
                continue
            if last_err != last_logged_err:
                print(f"[Gemini] {cur_model} attempt {attempt} failed: {last_err}", file=sys.stderr)
                last_logged_err = last_err
            if retry_sleep > 0:
                time.sleep(min(retry_sleep, 2.0 * attempt))
            continue

    raise RuntimeError(
        f"Gemini rotated call exhausted retry attempts on {book_code} ch{chapter_index} (last error: {last_err})."
    )


def _build_nvidia_request_body(
    model: str,
    payload: List[Dict[str, Any]],
    system_prompt: str,
    effort: str = "low",
    stream: bool = True,
    use_response_format: bool = True,
) -> Dict[str, Any]:
    user_json = json.dumps(payload, ensure_ascii=False)
    messages = [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": user_json},
    ]
    if is_kimi_k3_model(model):
        norm_effort = _normalize_kimi_reasoning_effort(effort)
        max_tokens = 32768 if norm_effort in ("high", "max") else 16384
        body: Dict[str, Any] = {
            "model": model,
            "messages": messages,
            "max_tokens": max_tokens,
            "stream": stream,
            "reasoning_effort": norm_effort,
        }
    else:
        body = {
            "model": model,
            "messages": messages,
            "temperature": 0.1,
            "max_tokens": 16384,
            "stream": stream,
        }
        if effort and effort != "off":
            body["reasoning_effort"] = effort
    if stream:
        body["stream_options"] = {"include_usage": True}
    if use_response_format and not is_gemma_model(model):
        body["response_format"] = {
            "type": "json_schema",
            "json_schema": {
                "name": "inline_nissaya",
                "strict": True,
                "schema": STRICT_JSON_SCHEMA,
            },
        }
    return body


def _parse_sse_chat_completion(lines_iter: Any) -> Tuple[str, Dict[str, int]]:
    content_parts: List[str] = []
    usage: Dict[str, int] = {"prompt_tokens": 0, "completion_tokens": 0}
    finish_reason: Optional[str] = None
    for raw_line in lines_iter:
        line = (
            raw_line.decode("utf-8", errors="replace")
            if isinstance(raw_line, (bytes, bytearray))
            else str(raw_line)
        ).strip()
        if not line or line.startswith(":") or not line.startswith("data:"):
            continue
        data_str = line[5:].strip()
        if data_str == "[DONE]":
            break
        chunk = json.loads(data_str)
        if not isinstance(chunk, dict):
            continue
        if chunk.get("error"):
            raise RuntimeError(f"Stream error: {chunk['error']}")
        u = chunk.get("usage")
        if isinstance(u, dict):
            usage["prompt_tokens"] = int(u.get("prompt_tokens", usage["prompt_tokens"]) or 0)
            usage["completion_tokens"] = int(u.get("completion_tokens", usage["completion_tokens"]) or 0)
        for ch in chunk.get("choices") or []:
            if not isinstance(ch, dict):
                continue
            delta = ch.get("delta")
            if isinstance(delta, dict) and isinstance(delta.get("content"), str):
                content_parts.append(delta["content"])
            if ch.get("finish_reason"):
                finish_reason = str(ch["finish_reason"])
    content = "".join(content_parts)
    if not content.strip() and finish_reason == "length":
        raise json.JSONDecodeError("Output truncated (finish_reason=length)", "", 0)
    return content, usage


def _poll_nvidia_async_status(
    resolved_base: str, req_id: str, api_key: str, timeout: int
) -> Dict[str, Any]:
    deadline = time.time() + max(30, int(timeout))
    status_url = f"{resolved_base}/status/{req_id}"
    headers = {"Authorization": f"Bearer {api_key}", "Accept": "application/json"}
    while time.time() < deadline:
        req = urllib.request.Request(status_url, headers=headers, method="GET")
        with urllib.request.urlopen(req, timeout=30) as resp:
            if resp.status == 200:
                return json.loads(resp.read().decode("utf-8"))
        time.sleep(2.0)
    raise TimeoutError(f"NVIDIA async request {req_id} timed out after {timeout}s")


def _call_nvidia_batch_once(
    api_key: str,
    model: str,
    payload: List[Dict[str, Any]],
    system_prompt: str,
    timeout: int,
    base_url: str = "",
    effort: str = "low",
    use_response_format: bool = True,
) -> Tuple[List[Dict[str, Any]], Dict[str, int]]:
    resolved_base = (base_url or NVIDIA_BASE_URL).rstrip("/")
    body = _build_nvidia_request_body(
        model=model,
        payload=payload,
        system_prompt=system_prompt,
        effort=effort,
        stream=True,
        use_response_format=use_response_format,
    )
    headers = {
        "Content-Type": "application/json",
        "Authorization": f"Bearer {api_key}",
        "Accept": "text/event-stream",
    }
    req = urllib.request.Request(
        f"{resolved_base}/chat/completions",
        data=json.dumps(body).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        if resp.status == 202:
            req_id = resp.headers.get("NVCF-REQID", "").strip()
            if not req_id:
                raise RuntimeError("NVIDIA API returned 202 Accepted without NVCF-REQID header")
            raw = _poll_nvidia_async_status(resolved_base, req_id, api_key, timeout)
            ch0 = (raw.get("choices") or [{}])[0]
            content = (ch0.get("message") or {}).get("content") or ""
            if not content.strip() and ch0.get("finish_reason") == "length":
                raise json.JSONDecodeError("Output truncated (finish_reason=length)", "", 0)
            u = raw.get("usage", {})
            usage = {
                "prompt_tokens": int(u.get("prompt_tokens", 0) or 0),
                "completion_tokens": int(u.get("completion_tokens", 0) or 0),
            }
        else:
            ctype = (resp.headers.get("Content-Type") or "").lower()
            if "text/event-stream" in ctype:
                content, usage = _parse_sse_chat_completion(resp)
            else:
                raw = json.loads(resp.read().decode("utf-8"))
                ch0 = (raw.get("choices") or [{}])[0]
                content = (ch0.get("message") or {}).get("content") or ""
                if not content.strip() and ch0.get("finish_reason") == "length":
                    raise json.JSONDecodeError("Output truncated (finish_reason=length)", "", 0)
                u = raw.get("usage", {})
                usage = {
                    "prompt_tokens": int(u.get("prompt_tokens", 0) or 0),
                    "completion_tokens": int(u.get("completion_tokens", 0) or 0),
                }

    parsed = _parse_json_response(content)
    if isinstance(parsed, list):
        items = parsed
    elif isinstance(parsed, dict):
        items = parsed.get("items")
        if not isinstance(items, list):
            items = next(
                (v for v in parsed.values() if isinstance(v, list) and (not v or isinstance(v[0], dict))),
                [],
            )
    else:
        items = []
    return (items if isinstance(items, list) else []), usage


def call_nvidia_rotated(
    rotator: KeyRotator,
    model: str,
    payload: List[Dict[str, Any]],
    system_prompt: str = SYSTEM_PROMPT,
    max_retries: int = 8,
    timeout: int = 180,
    base_url: str = "",
    effort: str = "low",
    log_dir: Optional[pathlib.Path] = None,
    book_code: str = "",
    chapter_index: int = 0,
    once_fn: Optional[Callable[..., Tuple[List[Dict[str, Any]], Dict[str, int]]]] = None,
    retry_sleep_base: float = 2.5,
) -> Tuple[List[Dict[str, Any]], Dict[str, int]]:
    """
    RPM/TPM-throttled NVIDIA NIM caller with key rotation and jittered retry
    for transient 503 Overloaded / 429 / network errors.
    """
    user_json = json.dumps(payload, ensure_ascii=False)
    est_tokens = estimate_tokens(user_json) + estimate_tokens(system_prompt)
    call_fn = once_fn or _call_nvidia_batch_once
    use_response_format = True
    last_err = ""

    for attempt in range(max_retries + 1):
        key = rotator.acquire(est_tokens, model=model)
        try:
            items, usage = call_fn(
                api_key=key,
                model=model,
                payload=payload,
                system_prompt=system_prompt,
                timeout=timeout,
                base_url=base_url,
                effort=effort,
                use_response_format=use_response_format,
            )
            rotator.record_result(key, success=True, model=model)
            if log_dir is not None:
                try:
                    log_dir.mkdir(parents=True, exist_ok=True)
                    ts = int(time.time() * 1000)
                    safe_m = re.sub(r"[^\w\-.]", "_", model)
                    lp = log_dir / f"{book_code}_ch{chapter_index}_{safe_m}_{ts}.json"
                    lp.write_text(
                        json.dumps({"model": model, "items": items, "usage": usage}, ensure_ascii=False),
                        encoding="utf-8",
                    )
                except Exception:
                    pass
            return items, usage
        except json.JSONDecodeError as exc:
            rotator.record_result(key, success=False, error=f"JSONDecodeError: {exc}", model=model)
            raise
        except urllib.error.HTTPError as e:
            err_body = (e.read().decode("utf-8", errors="replace")[:400] if getattr(e, "fp", None) is not None else str(e.reason or ""))
            last_err = f"HTTP {e.code}: {err_body}"
            rotator.record_result(key, success=False, error=last_err, model=model)
            if e.code in (401, 403):
                rotator.remove(key, reason=last_err, model=model)
                if rotator.remaining_key_count() == 0:
                    raise AllKeysExhaustedError(f"All NVIDIA API keys invalid or exhausted ({last_err}).") from e
                continue
            if e.code == 422:
                if use_response_format and "response_format" in err_body.lower():
                    use_response_format = False
                    print(
                        f"[NVIDIA] {model} rejected response_format (422); retrying without json_schema.",
                        file=sys.stderr,
                    )
                    continue
                raise RuntimeError(f"NVIDIA 422 validation error ({model}): {err_body}") from e
            if e.code in (429, 500, 502, 503, 504, 520, 522, 524) and attempt < max_retries:
                ra = e.headers.get("Retry-After") if e.headers else None
                if ra and ra.strip().isdigit():
                    delay = float(ra.strip())
                elif retry_sleep_base <= 0:
                    delay = 0.0
                else:
                    delay = min(30.0, retry_sleep_base * (1.6 ** attempt)) + random.uniform(0.3, 1.5)
                reason = "Overloaded" if e.code == 503 else ("Rate limited" if e.code == 429 else "Server error")
                print(
                    f"[NVIDIA] HTTP {e.code} ({reason}) attempt {attempt + 1}/{max_retries + 1} "
                    f"— retrying in {delay:.1f}s...",
                    file=sys.stderr,
                )
                if delay > 0:
                    time.sleep(delay)
                continue
            raise RuntimeError(f"NVIDIA API error ({model}): {last_err}") from e
        except (urllib.error.URLError, TimeoutError, socket.timeout, ConnectionError, RuntimeError) as exc:
            last_err = f"{type(exc).__name__}: {exc}"
            rotator.record_result(key, success=False, error=last_err, model=model)
            if attempt < max_retries:
                delay = (
                    0.0
                    if retry_sleep_base <= 0
                    else min(30.0, retry_sleep_base * (1.6 ** attempt)) + random.uniform(0.3, 1.5)
                )
                print(
                    f"[NVIDIA] {last_err[:120]} (attempt {attempt + 1}/{max_retries + 1}) — retrying in {delay:.1f}s...",
                    file=sys.stderr,
                )
                if delay > 0:
                    time.sleep(delay)
                continue
            raise RuntimeError(f"NVIDIA call failed after {max_retries + 1} attempts: {last_err}") from exc

    raise RuntimeError(f"NVIDIA call exhausted retry attempts on {book_code} ch{chapter_index}: {last_err}")


def _is_quota_or_auth_error(err: Exception) -> bool:
    if isinstance(err, AllKeysExhaustedError):
        return True
    msg = str(err)
    return (
        "AllKeysExhaustedError" in msg
        or "All Gemini" in msg
        or "All NVIDIA" in msg
        or "NVIDIA API key" in msg
        or "RESOURCE_EXHAUSTED" in msg
        or "Individual quota reached" in msg
        or "Authentication required" in msg
    )


def align_chapter_with_ai(
    db_dir: pathlib.Path,
    out_conn: sqlite3.Connection,
    db_lock: threading.Lock,
    book_code: str,
    chapter_index: int,
    lang: str,
    provider: str,
    api_key: str,
    model: str,
    batch_size: int = 10,
    force: bool = False,
    para_start: Optional[int] = None,
    para_end: Optional[int] = None,
    max_retries: int = 3,
    llm_caller: Optional[Callable[..., Tuple[List[Dict[str, Any]], Dict[str, int]]]] = None,
    dpd_lookup: Optional[DpdGlossaryLookup] = None,
    base_url: str = "",
    effort: str = "",
    rotator: Optional[KeyRotator] = None,
    model_pool: Optional[ModelPool] = None,
    log_dir: Optional[pathlib.Path] = None,
    wait_for_rpd_reset: bool = False,
    timeout: int = 120,
) -> Dict[str, Any]:
    raw_paras = load_chapter_sentences(
        db_dir,
        book_code,
        chapter_index,
        lang,
        para_start=para_start,
        para_end=para_end,
        dpd_lookup=dpd_lookup,
    )
    if not raw_paras:
        return {
            "book": book_code,
            "chapter": chapter_index,
            "lang": lang,
            "status": "empty",
            "total": 0,
            "aligned": 0,
            "skipped": 0,
            "repaired": 0,
            "failed": 0,
            "prompt_tokens": 0,
            "completion_tokens": 0,
        }

    with db_lock:
        existing_pack = read_existing_pack(out_conn, book_code, chapter_index, lang)

    merged_paragraphs: Dict[str, List[Dict[str, Any]]] = {}
    if existing_pack and isinstance(existing_pack.get("paragraphs"), dict):
        for k, v in existing_pack["paragraphs"].items():
            if isinstance(v, list):
                merged_paragraphs[str(k)] = list(v)

    existing_ai_by_id: Dict[str, Dict[str, Any]] = {}
    if not force:
        for pk, slist in merged_paragraphs.items():
            for item in slist:
                if isinstance(item, dict) and item.get("source") == "ai" and item.get("pairs"):
                    existing_ai_by_id[f"p{pk}_l{item.get('line')}"] = item

    target_sentences: List[Dict[str, Any]] = []
    skipped = 0
    for pk, slist in raw_paras.items():
        for s in slist:
            if s["id"] in existing_ai_by_id:
                skipped += 1
            else:
                target_sentences.append(s)

    total_in_scope = skipped + len(target_sentences)
    if not target_sentences:
        return {
            "book": book_code,
            "chapter": chapter_index,
            "lang": lang,
            "status": "cached",
            "total": total_in_scope,
            "aligned": skipped,
            "skipped": skipped,
            "repaired": 0,
            "failed": 0,
            "prompt_tokens": 0,
            "completion_tokens": 0,
        }

    used_models: List[str] = []
    if llm_caller is not None:
        caller = llm_caller
    elif rotator is not None and model_pool is not None and provider in ("gemini", "vertex") and not base_url:
        def _rotated_caller(
            provider: str,
            api_key: str,
            model: str,
            payload: List[Dict[str, Any]],
            system_prompt: str = SYSTEM_PROMPT,
            max_retries: int = 3,
            **_: Any,
        ) -> Tuple[List[Dict[str, Any]], Dict[str, int]]:
            return call_gemini_rotated(
                rotator=rotator,
                pool=model_pool,
                provider=provider,
                payload=payload,
                system_prompt=system_prompt,
                log_dir=log_dir,
                book_code=book_code,
                chapter_index=chapter_index,
                used_model_out=used_models,
                wait_for_rpd_reset=wait_for_rpd_reset,
            )
        caller = _rotated_caller
    elif rotator is not None and provider == "nvidia":
        def _nvidia_rotated_caller(
            provider: str,
            api_key: str,
            model: str,
            payload: List[Dict[str, Any]],
            system_prompt: str = SYSTEM_PROMPT,
            max_retries: int = 8,
            base_url: str = "",
            effort: str = "low",
            timeout: int = 180,
            **_: Any,
        ) -> Tuple[List[Dict[str, Any]], Dict[str, int]]:
            return call_nvidia_rotated(
                rotator=rotator,
                model=model,
                payload=payload,
                system_prompt=system_prompt,
                max_retries=max_retries,
                timeout=timeout,
                base_url=base_url,
                effort=effort,
                log_dir=log_dir,
                book_code=book_code,
                chapter_index=chapter_index,
            )
        caller = _nvidia_rotated_caller
    else:
        caller = call_llm_batch

    llm_by_id: Dict[str, List[List[str]]] = {}
    validated: Dict[str, Tuple[List[List[str]], Dict[str, Any]]] = {}
    prompt_tokens = 0
    completion_tokens = 0

    def _checkpoint_validated_to_db() -> Tuple[int, float]:
        effective_model = used_models[-1] if used_models else model
        for pk, slist in raw_paras.items():
            existing_by_line = {
                int(x.get("line", 0)): x for x in merged_paragraphs.get(pk, []) if isinstance(x, dict)
            }
            rebuilt_pk: List[Dict[str, Any]] = []
            for s in slist:
                sid = s["id"]
                if sid in validated:
                    pairs, m = validated[sid]
                    rebuilt_pk.append({
                        "line": s["line"],
                        "pairs": pairs,
                        "source": "ai",
                        "coverage": m["coverage"],
                    })
                elif not force and s["line"] in existing_by_line and existing_by_line[s["line"]].get("source") == "ai":
                    rebuilt_pk.append(existing_by_line[s["line"]])
                else:
                    rebuilt_pk.append({
                        "line": s["line"],
                        "pairs": [[s["trans"], ""]],
                        "source": "unaligned",
                        "coverage": 0.0,
                    })
            merged_paragraphs[pk] = rebuilt_pk

        cov_sum_cp = 0.0
        cov_cnt_cp = 0
        aligned_cp = 0
        for slist in merged_paragraphs.values():
            for it in slist:
                cov_sum_cp += float(it.get("coverage", 0.0) or 0.0)
                cov_cnt_cp += 1
                if it.get("source") == "ai":
                    aligned_cp += 1
        cov_cp = round(cov_sum_cp / cov_cnt_cp, 3) if cov_cnt_cp > 0 else 0.0
        if aligned_cp > 0:
            pack_cp = {
                "source": "ai",
                "model": effective_model,
                "provider": provider,
                "coverage": cov_cp,
                "paragraphs": merged_paragraphs,
            }
            with db_lock:
                save_pack_to_db(out_conn, book_code, chapter_index, lang, pack_cp)
        return aligned_cp, cov_cp

    eff_batch = max(1, min(20, int(batch_size or 10)))
    total_batches = (len(target_sentences) + eff_batch - 1) // eff_batch
    for i in range(0, len(target_sentences), eff_batch):
        batch = target_sentences[i : i + eff_batch]
        batch_num = i // eff_batch + 1
        batch_t0 = time.time()
        batch_by_id = {s["id"]: s for s in batch}
        payload = []
        for s in batch:
            item: Dict[str, Any] = {"id": s["id"], "pali": s["pali"], "trans": s["trans"]}
            if s.get("dpd_glossary"):
                item["dpd_glossary"] = s["dpd_glossary"]
            payload.append(item)

        try:
            items, usage = _call_batch_resilient(
                caller=caller,
                provider=provider,
                api_key=api_key,
                model=model,
                payload=payload,
                system_prompt=SYSTEM_PROMPT,
                max_retries=max_retries,
                base_url=base_url,
                effort=effort,
                timeout=timeout,
            )
        except Exception as exc:
            if _is_quota_or_auth_error(exc):
                raise RuntimeError(f"QUOTA_OR_AUTH_STOP: {exc}") from exc
            raise

        prompt_tokens += usage.get("prompt_tokens", 0)
        completion_tokens += usage.get("completion_tokens", 0)
        newly_saved_this_batch = 0
        first_fail_reason = ""
        for it in items:
            if isinstance(it, dict) and it.get("id") and isinstance(it.get("pairs"), list):
                sid = str(it["id"])
                cleaned = sanitize_pairs(it["pairs"])
                llm_by_id[sid] = cleaned
                s_ref = batch_by_id.get(sid)
                if s_ref and cleaned:
                    m = compute_alignment_metrics(s_ref["pali"], s_ref["trans"], cleaned)
                    if m["passed"]:
                        validated[sid] = (cleaned, m)
                        newly_saved_this_batch += 1
                    elif not first_fail_reason:
                        first_fail_reason = m["error_reason"]

        if newly_saved_this_batch < len(batch) and not first_fail_reason:
            for s in batch:
                if s["id"] not in validated:
                    first_fail_reason = f"missing id {s['id']}"
                    break

        if newly_saved_this_batch > 0:
            _checkpoint_validated_to_db()
        if llm_caller is None:
            dt = time.time() - batch_t0
            diag = (
                f" | got={len(items)} err={first_fail_reason[:120]}"
                if newly_saved_this_batch < len(batch) and first_fail_reason
                else ""
            )
            print(
                f"    [batch {batch_num}/{total_batches}] {book_code} ch{chapter_index} ({lang}): "
                f"+{newly_saved_this_batch}/{len(batch)} ok | saved={len(validated)}/{len(target_sentences)} | "
                f"{dt:.1f}s | tok={usage.get('prompt_tokens', 0)}+{usage.get('completion_tokens', 0)}{diag}",
                flush=True,
            )

    # Collect any sentences that failed Pass 1 for Pass 2 repair retry
    failed_for_repair: List[Tuple[Dict[str, Any], List[List[str]], str]] = []

    for s in target_sentences:
        if s["id"] in validated:
            continue
        cand = llm_by_id.get(s["id"], [])
        if cand:
            m = compute_alignment_metrics(s["pali"], s["trans"], cand)
            failed_for_repair.append((s, cand, m["error_reason"]))
        else:
            failed_for_repair.append((s, [], "No pairs returned for this sentence ID."))

    # Repair Pass 2 (1 automatic retry on failed sentences)
    repaired = 0
    if failed_for_repair:
        repair_by_id: Dict[str, List[List[str]]] = {}
        for i in range(0, len(failed_for_repair), eff_batch):
            batch = failed_for_repair[i : i + eff_batch]
            repair_payload = []
            for s, prev_pairs, reason in batch:
                item = {
                    "id": s["id"],
                    "pali": s["pali"],
                    "trans": s["trans"],
                    "previous_error": reason,
                    "previous_pairs": prev_pairs,
                }
                if s.get("dpd_glossary"):
                    item["dpd_glossary"] = s["dpd_glossary"]
                repair_payload.append(item)
            try:
                items, usage = _call_batch_resilient(
                    caller=caller,
                    provider=provider,
                    api_key=api_key,
                    model=model,
                    payload=repair_payload,
                    system_prompt=REPAIR_SYSTEM_PROMPT,
                    max_retries=max_retries,
                    base_url=base_url,
                    effort=effort,
                    timeout=timeout,
                )
                prompt_tokens += usage.get("prompt_tokens", 0)
                completion_tokens += usage.get("completion_tokens", 0)
                for it in items:
                    if isinstance(it, dict) and it.get("id") and isinstance(it.get("pairs"), list):
                        repair_by_id[str(it["id"])] = sanitize_pairs(it["pairs"])
            except Exception:
                pass

        for s, _, _ in failed_for_repair:
            cand = repair_by_id.get(s["id"], [])
            if cand:
                m = compute_alignment_metrics(s["pali"], s["trans"], cand)
                if m["passed"]:
                    validated[s["id"]] = (cand, m)
                    repaired += 1

    # Rebuild affected paragraphs and commit to inline_nissaya.db
    newly_aligned = 0
    failed_final = 0
    target_id_set = {s["id"] for s in target_sentences}

    for pk, slist in raw_paras.items():
        existing_by_line = {int(x.get("line", 0)): x for x in merged_paragraphs.get(pk, []) if isinstance(x, dict)}
        rebuilt: List[Dict[str, Any]] = []
        for s in slist:
            sid = s["id"]
            if sid in validated:
                pairs, m = validated[sid]
                newly_aligned += 1
                rebuilt.append({
                    "line": s["line"],
                    "pairs": pairs,
                    "source": "ai",
                    "coverage": m["coverage"],
                })
            elif not force and s["line"] in existing_by_line and existing_by_line[s["line"]].get("source") == "ai":
                rebuilt.append(existing_by_line[s["line"]])
            else:
                if sid in target_id_set:
                    failed_final += 1
                rebuilt.append({
                    "line": s["line"],
                    "pairs": [[s["trans"], ""]],
                    "source": "unaligned",
                    "coverage": 0.0,
                })
        merged_paragraphs[pk] = rebuilt

    cov_sum = 0.0
    cov_cnt = 0
    aligned_total = 0
    for slist in merged_paragraphs.values():
        for it in slist:
            cov_sum += float(it.get("coverage", 0.0) or 0.0)
            cov_cnt += 1
            if it.get("source") == "ai":
                aligned_total += 1

    pack = {
        "source": "ai" if aligned_total > 0 else "unaligned",
        "model": model,
        "provider": provider,
        "coverage": round(cov_sum / cov_cnt, 3) if cov_cnt > 0 else 0.0,
        "paragraphs": merged_paragraphs,
    }

    if aligned_total > 0:
        with db_lock:
            save_pack_to_db(out_conn, book_code, chapter_index, lang, pack)

    return {
        "book": book_code,
        "chapter": chapter_index,
        "lang": lang,
        "status": "aligned" if aligned_total > 0 else "failed",
        "total": total_in_scope,
        "aligned": newly_aligned + skipped,
        "newly_aligned": newly_aligned,
        "skipped": skipped,
        "repaired": repaired,
        "failed": failed_final,
        "coverage": pack["coverage"],
        "prompt_tokens": prompt_tokens,
        "completion_tokens": completion_tokens,
    }


def export_gemini_batch_jsonl(
    db_dir: pathlib.Path,
    out_db_path: pathlib.Path,
    targets: List[Tuple[str, int, str]],
    out_jsonl_path: pathlib.Path,
    batch_size: int = 12,
    force: bool = False,
) -> Tuple[int, int]:
    """Export Gemini Batch API JSONL requests (50% cost discount for large canon runs)."""
    conn = init_inline_nissaya_db(out_db_path)
    dpd = DpdGlossaryLookup(db_dir)
    out_jsonl_path.parent.mkdir(parents=True, exist_ok=True)
    req_count = 0
    sent_count = 0

    with out_jsonl_path.open("w", encoding="utf-8") as fh:
        for book_code, chap_idx, lang in targets:
            raw_paras = load_chapter_sentences(db_dir, book_code, chap_idx, lang, dpd_lookup=dpd)
            if not raw_paras:
                continue
            existing = None if force else read_existing_pack(conn, book_code, chap_idx, lang)
            existing_ids = set()
            if existing and isinstance(existing.get("paragraphs"), dict):
                for pk, slist in existing["paragraphs"].items():
                    for it in slist:
                        if isinstance(it, dict) and it.get("source") == "ai":
                            existing_ids.add(f"p{pk}_l{it.get('line')}")

            pending = [
                s
                for slist in raw_paras.values()
                for s in slist
                if s["id"] not in existing_ids
            ]
            if not pending:
                continue

            for idx, i in enumerate(range(0, len(pending), batch_size)):
                chunk = pending[i : i + batch_size]
                payload = []
                for s in chunk:
                    item: Dict[str, Any] = {"id": s["id"], "pali": s["pali"], "trans": s["trans"]}
                    if s.get("dpd_glossary"):
                        item["dpd_glossary"] = s["dpd_glossary"]
                    payload.append(item)

                line_obj = {
                    "key": f"{book_code}::{chap_idx}::{lang}::b{idx}",
                    "request": {
                        "system_instruction": {"parts": [{"text": SYSTEM_PROMPT}]},
                        "contents": [
                            {"role": "user", "parts": [{"text": json.dumps(payload, ensure_ascii=False)}]}
                        ],
                        "generation_config": {
                            "temperature": 0.1,
                            "response_mime_type": "application/json",
                        },
                    },
                }
                fh.write(json.dumps(line_obj, ensure_ascii=False) + "\n")
                req_count += 1
                sent_count += len(chunk)

    conn.close()
    return req_count, sent_count


def import_gemini_batch_jsonl(
    db_dir: pathlib.Path,
    out_db_path: pathlib.Path,
    in_jsonl_path: pathlib.Path,
    model: str = DEFAULT_MODELS["gemini"],
    provider: str = "gemini",
) -> Dict[str, int]:
    """Import completed Gemini Batch API JSONL results, validate strictly, and save into inline_nissaya.db."""
    conn = init_inline_nissaya_db(out_db_path)
    grouped: Dict[Tuple[str, int, str], Dict[str, List[List[str]]]] = {}

    with in_jsonl_path.open("r", encoding="utf-8") as fh:
        for raw_line in fh:
            line = raw_line.strip()
            if not line:
                continue
            obj = json.loads(line)
            key = str(obj.get("key", ""))
            key_parts = key.split("::")
            if len(key_parts) < 3:
                continue
            bcode, chap_str, lang = key_parts[0], key_parts[1], key_parts[2]
            chap_idx = int(chap_str)

            resp = obj.get("response", {})
            parts = resp.get("candidates", [{}])[0].get("content", {}).get("parts", [])
            text = "".join(p.get("text", "") for p in parts if isinstance(p, dict) and not p.get("thought"))
            if not text.strip():
                continue
            try:
                parsed = _parse_json_response(text)
            except Exception:
                continue

            bucket = grouped.setdefault((bcode, chap_idx, lang), {})
            for it in parsed.get("items", []):
                if isinstance(it, dict) and it.get("id") and isinstance(it.get("pairs"), list):
                    bucket[str(it["id"])] = sanitize_pairs(it["pairs"])

    chapters_saved = 0
    sentences_validated = 0
    sentences_rejected = 0

    for (bcode, chap_idx, lang), by_id in grouped.items():
        raw_paras = load_chapter_sentences(db_dir, bcode, chap_idx, lang)
        if not raw_paras:
            continue
        existing = read_existing_pack(conn, bcode, chap_idx, lang)
        merged: Dict[str, List[Dict[str, Any]]] = {}
        if existing and isinstance(existing.get("paragraphs"), dict):
            for k, v in existing["paragraphs"].items():
                if isinstance(v, list):
                    merged[str(k)] = list(v)

        for pk, slist in raw_paras.items():
            prev_by_line = {int(x.get("line", 0)): x for x in merged.get(pk, []) if isinstance(x, dict)}
            rebuilt = []
            for s in slist:
                cand = by_id.get(s["id"])
                if cand:
                    m = compute_alignment_metrics(s["pali"], s["trans"], cand)
                    if m["passed"]:
                        sentences_validated += 1
                        rebuilt.append({
                            "line": s["line"],
                            "pairs": cand,
                            "source": "ai",
                            "coverage": m["coverage"],
                        })
                        continue
                    sentences_rejected += 1
                prev = prev_by_line.get(s["line"])
                if prev and prev.get("source") == "ai":
                    rebuilt.append(prev)
                else:
                    rebuilt.append({
                        "line": s["line"],
                        "pairs": [[s["trans"], ""]],
                        "source": "unaligned",
                        "coverage": 0.0,
                    })
            merged[pk] = rebuilt

        cov_sum = sum(float(it.get("coverage", 0.0)) for sl in merged.values() for it in sl)
        cov_cnt = sum(len(sl) for sl in merged.values())
        aligned_cnt = sum(1 for sl in merged.values() for it in sl if it.get("source") == "ai")
        if aligned_cnt > 0:
            save_pack_to_db(
                conn,
                bcode,
                chap_idx,
                lang,
                {
                    "source": "ai",
                    "model": model,
                    "provider": provider,
                    "coverage": round(cov_sum / cov_cnt, 3) if cov_cnt > 0 else 0.0,
                    "paragraphs": merged,
                },
            )
            chapters_saved += 1

    conn.close()
    return {
        "chapters_saved": chapters_saved,
        "sentences_validated": sentences_validated,
        "sentences_rejected": sentences_rejected,
    }


def print_status(out_db_path: pathlib.Path) -> int:
    if not out_db_path.exists():
        print(f"Database does not exist yet: {out_db_path}")
        return 0
    conn = init_inline_nissaya_db(out_db_path)
    rows = conn.execute(
        """
        SELECT
            p.lang,
            COUNT(DISTINCT p.book_code) AS books,
            COUNT(*) AS chapters,
            COALESCE(SUM(p.aligned_sentences), 0) AS aligned_sents,
            COALESCE(SUM(p.total_sentences), 0) AS total_sents,
            COALESCE(
                (
                    SELECT p2.model
                    FROM inline_nissaya_packs p2
                    WHERE p2.lang = p.lang AND p2.source IN ('ai', 'prebuilt')
                    ORDER BY p2.updated_at DESC
                    LIMIT 1
                ),
                ''
            ) AS latest_model,
            MAX(p.updated_at) AS last_updated
        FROM inline_nissaya_packs p
        WHERE p.source IN ('ai', 'prebuilt')
        GROUP BY p.lang
        ORDER BY chapters DESC, p.lang ASC
        """
    ).fetchall()

    model_rows = conn.execute(
        """
        SELECT
            model,
            provider,
            COUNT(DISTINCT book_code) AS books,
            COUNT(*) AS chapters,
            COALESCE(SUM(aligned_sentences), 0) AS aligned_sents,
            COALESCE(SUM(total_sentences), 0) AS total_sents,
            MAX(updated_at) AS last_updated
        FROM inline_nissaya_packs
        WHERE source IN ('ai', 'prebuilt')
        GROUP BY model, provider
        ORDER BY last_updated DESC, chapters DESC
        """
    ).fetchall()

    recent_rows = conn.execute(
        """
        SELECT
            book_code,
            chapter_index,
            lang,
            aligned_sentences,
            total_sentences,
            model,
            updated_at
        FROM inline_nissaya_packs
        WHERE source IN ('ai', 'prebuilt')
        ORDER BY updated_at DESC
        LIMIT 15
        """
    ).fetchall()
    conn.close()

    size_kb = out_db_path.stat().st_size / 1024.0
    print(f"Inline Nissaya DB: {out_db_path} ({size_kb:.1f} KB)")
    if not rows:
        print("  (0 aligned chapters stored yet)")
        return 0

    print(f"{'Lang':<12} {'Books':>6} {'Chapters':>9} {'Aligned/Total Sents':>22} {'Latest Model':<28} {'Last Updated'}")
    print("-" * 108)
    for lang, books, chaps, aligned, total, model, updated in rows:
        print(f"{lang:<12} {books:>6} {chaps:>9} {f'{aligned}/{total}':>22} {model:<28} {updated}")

    if model_rows:
        print("\nBy Model:")
        print(f"{'Model':<28} {'Provider':<12} {'Books':>6} {'Chapters':>9} {'Aligned/Total Sents':>22} {'Last Updated'}")
        print("-" * 110)
        for model, provider, books, chaps, aligned, total, updated in model_rows:
            print(f"{(model or '-'):<28} {(provider or '-'):<12} {books:>6} {chaps:>9} {f'{aligned}/{total}':>22} {updated}")

    if recent_rows:
        print("\nRecently Updated Chapters (latest 15):")
        print(f"{'Book':<16} {'Ch':>4} {'Lang':<6} {'Aligned/Total':>15} {'Model':<28} {'Updated At'}")
        print("-" * 102)
        for bcode, ch, lang, aligned, total, model, updated in recent_rows:
            print(f"{bcode:<16} {ch:>4} {lang:<6} {f'{aligned}/{total}':>15} {(model or '-'):<28} {updated}")

    return 0


def run_self_test() -> int:
    print("Running build_inline_nissaya_db.py self-test...")

    # 1. DPD glossary extraction test on real dictionaries.db
    sample_veranja_pali = (
        "‘‘samaṇo khalu, bho, gotamo sakyaputto sakyakulā pabbajito "
        "verañjāyaṃ viharati naḷerupucimandamūle mahatā bhikkhusaṅghena "
        "saddhiṃ pañcamattehi bhikkhusatehi."
    )
    sample_veranja_trans = (
        "“The ascetic Gotama, the Sakyan, who has gone forth from the Sakyan clan, "
        "is dwelling at Verañjā, at the foot of the Nimba tree of Naḷeru, "
        "together with a great Saṅgha of five hundred bhikkhus."
    )
    if (DEFAULT_DB_DIR / "dictionaries.db").exists():
        dpd = DpdGlossaryLookup(DEFAULT_DB_DIR)
        gloss = dpd.build_sentence_glossary(sample_veranja_pali)
        assert "samaṇo" in gloss and "ascetic" in gloss["samaṇo"].lower(), f"Bad DPD gloss for samaṇo: {gloss.get('samaṇo')}"
        assert "naḷerupucimandamūle" in gloss and "neem" in gloss["naḷerupucimandamūle"].lower(), f"Bad DPD gloss: {gloss.get('naḷerupucimandamūle')}"
        assert "sakyakulā" in gloss and "sakyan" in gloss["sakyakulā"].lower()
        assert "viharati" in gloss and "dwell" in gloss["viharati"].lower()

    # 2. Anti-zipping validator MUST REJECT blind word-by-word zipping!
    bad_zipped_pairs = sanitize_pairs([
        ["“The", "samaṇo"],
        ["ascetic", "khalu"],
        ["Gotama, the", "bho"],
        ["Sakyan,", "gotamo"],
        ["who", "sakyaputto"],
        ["has", "sakyakulā"],
        ["gone", "pabbajito"],
        ["forth", "verañjāyaṃ"],
        ["from", "viharati"],
        ["the", "naḷerupucimandamūle"],
        ["Sakyan", "mahatā"],
        ["clan,", "bhikkhusaṅghena"],
        ["is", "saddhiṃ"],
        ["dwelling", "pañcamattehi"],
        ["at", "bhikkhusatehi."],
        ["Verañjā, at the foot of the Nimba tree of Naḷeru, together with a great Saṅgha of five hundred bhikkhus.", ""],
    ])
    assert bad_zipped_pairs[14][1] == "bhikkhusatehi", "Trailing period should be stripped from Pāḷi span"
    m_zipped = compute_alignment_metrics(sample_veranja_pali, sample_veranja_trans, bad_zipped_pairs)
    assert m_zipped["passed"] is False, f"Validator MUST reject blind positional zipping! Got: {m_zipped}"
    assert m_zipped["bad_function_pairs"] >= 5

    # 3. Good semantic alignment MUST PASS
    good_veranja_pairs = sanitize_pairs([
        ["“The ascetic", "samaṇo"],
        ["Gotama,", "gotamo"],
        ["the Sakyan,", "sakyaputto"],
        ["who has gone forth", "pabbajito"],
        ["from the Sakyan clan,", "sakyakulā"],
        ["is dwelling", "viharati"],
        ["at Verañjā,", "verañjāyaṃ"],
        ["at the foot of the Nimba tree of Naḷeru,", "naḷerupucimandamūle"],
        ["together with", "saddhiṃ"],
        ["a great Saṅgha", "mahatā bhikkhusaṅghena"],
        ["of five hundred bhikkhus.", "pañcamattehi bhikkhusatehi"],
    ])
    m_veranja_good = compute_alignment_metrics(sample_veranja_pali, sample_veranja_trans, good_veranja_pairs)
    assert m_veranja_good["passed"] is True, f"Good alignment should pass: {m_veranja_good}"
    assert m_veranja_good["pali_grounded_pct"] == 100.0

    # 4. Basic rendering & verbatim mismatch check
    pali = "Tena samayena buddho bhagavā verañjāyaṃ viharati."
    trans = "At that time, the Blessed One was dwelling at Verañjā."
    good_pairs = [
        ["At that time,", "tena samayena"],
        ["the Blessed One", "buddho bhagavā"],
        ["was dwelling", "viharati"],
        ["at Verañjā.", "verañjāyaṃ"],
    ]
    m_good = compute_alignment_metrics(pali, trans, good_pairs)
    assert m_good["passed"] is True
    assert m_good["pali_grounded_pct"] == 100.0
    rendered = render_inline_nissaya(good_pairs)
    assert "At that time (tena samayena)," in rendered

    bad_pairs = [["At that time,", "tena samayena"], ["the Buddha was dwelling.", "buddho viharati"]]
    m_bad = compute_alignment_metrics(pali, trans, bad_pairs)
    assert m_bad["passed"] is False
    assert m_bad["exact_words_match"] is False

    # 3. End-to-end DB write, repair retry, resume skip, and JSONL batch round-trip using real local DBs if available
    with tempfile.TemporaryDirectory(prefix="inline_nissaya_selftest_") as td:
        tmp_db = pathlib.Path(td) / "inline_nissaya.db"
        conn = init_inline_nissaya_db(tmp_db)
        save_pack_to_db(
            conn,
            "vin01m.mul",
            0,
            "en",
            {
                "source": "ai",
                "model": "gemini-flash-lite-latest",
                "provider": "gemini",
                "coverage": 0.95,
                "paragraphs": {
                    "4": [{"line": 1, "pairs": good_pairs, "source": "ai", "coverage": 1.0}]
                },
            },
        )
        loaded = read_existing_pack(conn, "vin01m.mul", 0, "en")
        assert loaded is not None
        assert loaded["source"] == "ai"
        assert loaded["alignedSentences"] == 1
        assert loaded["paragraphs"]["4"][0]["pairs"] == good_pairs

        # Test repair retry on live tipitaka.db if present
        if (DEFAULT_DB_DIR / "tipitaka.db").exists() and (DEFAULT_DB_DIR / "translation_en.db").exists():
            tmp_db2 = pathlib.Path(td) / "inline_nissaya_retry.db"
            conn2 = init_inline_nissaya_db(tmp_db2)
            call_count = {"n": 0}

            def mock_llm(provider, api_key, model, payload, system_prompt, max_retries):
                call_count["n"] += 1
                items = []
                for it in payload:
                    if call_count["n"] == 1 and it == payload[0]:
                        # Force verbatim failure on first sentence in pass 1 to verify repair retry
                        items.append({"id": it["id"], "pairs": [["broken paraphrase", "tena"]]})
                    else:
                        first_pali = (normalize_words(it["pali"]) or [""])[0]
                        items.append({"id": it["id"], "pairs": [[it["trans"], first_pali]]})
                return items, {"prompt_tokens": 100, "completion_tokens": 50}

            res = align_chapter_with_ai(
                db_dir=DEFAULT_DB_DIR,
                out_conn=conn2,
                db_lock=threading.Lock(),
                book_code="vin01m.mul",
                chapter_index=0,
                lang="en",
                provider="gemini",
                api_key="test-key",
                model="gemini-flash-lite-latest",
                batch_size=10,
                para_start=4,
                para_end=4,
                llm_caller=mock_llm,
            )
            assert res["repaired"] == 1, f"Expected 1 repaired sentence, got {res}"
            assert res["failed"] == 0, f"Expected 0 failed sentences, got {res}"

            # Resume run must skip already-aligned sentences (0 new LLM calls)
            prev_calls = call_count["n"]
            res2 = align_chapter_with_ai(
                db_dir=DEFAULT_DB_DIR,
                out_conn=conn2,
                db_lock=threading.Lock(),
                book_code="vin01m.mul",
                chapter_index=0,
                lang="en",
                provider="gemini",
                api_key="test-key",
                model="gemini-flash-lite-latest",
                batch_size=10,
                para_start=4,
                para_end=4,
                llm_caller=mock_llm,
            )
            assert res2["status"] == "cached", f"Expected cached status on resume, got {res2}"
            assert call_count["n"] == prev_calls, "Resume should not fire any new LLM calls"
            conn2.close()

        conn.close()

    # 5. Gemma detection + resilient JSON parser + batch bisection test
    assert is_gemma_model("gemma-4-31b-it") is True
    assert is_gemma_model("google/gemma-3-27b-it") is True
    assert is_gemma_model("gemini-flash-lite-latest") is False

    parsed_gemma = _parse_json_response('Here is the JSON:\n```json\n{"items": [{"id": "p1", "pairs": [["a", "b"],],}]}\n```')
    assert parsed_gemma["items"][0]["id"] == "p1"

    bisect_calls = {"n": 0}
    def flaky_json_caller(provider, api_key, model, payload, system_prompt, max_retries):
        bisect_calls["n"] += 1
        if len(payload) > 1:
            raise json.JSONDecodeError("bad json", "{", 0)
        return [{"id": payload[0]["id"], "pairs": [["ok", "tena"]]}], {"prompt_tokens": 10, "completion_tokens": 5}

    bi_items, bi_usage = _call_batch_resilient(
        flaky_json_caller, "gemini", "k", "gemma-4-31b-it",
        [{"id": "s1"}, {"id": "s2"}], SYSTEM_PROMPT, 0
    )
    assert len(bi_items) == 2 and bisect_calls["n"] == 3 and bi_usage["prompt_tokens"] == 20

    # 6. agy CLI provider credential resolution & JSON envelope parser tests
    assert resolve_credentials("agy", "") == ("agy", "")

    agy_struct_stdout = json.dumps({
        "conversation_id": "abc",
        "status": "SUCCESS",
        "response": '{"items":[{"id":"p1","pairs":[["Homage","namo"]]}]}',
        "structured_output": {"items": [{"id": "p1", "pairs": [["Homage", "namo"]]}]},
        "usage": {"input_tokens": 1200, "output_tokens": 45},
    })
    agy_items, agy_usage = _parse_agy_cli_output(agy_struct_stdout)
    assert len(agy_items) == 1 and agy_items[0]["id"] == "p1"
    assert agy_usage == {"prompt_tokens": 1200, "completion_tokens": 45}

    agy_resp_stdout = json.dumps({
        "status": "SUCCESS",
        "response": '```json\n{"items":[{"id":"p2","pairs":[["at that time","tena samayena"]]}]}\n```',
        "usage": {"input_tokens": 500, "output_tokens": 30},
    })
    agy_items2, agy_usage2 = _parse_agy_cli_output(agy_resp_stdout)
    assert len(agy_items2) == 1 and agy_items2[0]["id"] == "p2"
    assert agy_usage2 == {"prompt_tokens": 500, "completion_tokens": 30}

    agy_result_stdout = json.dumps({
        "result": '{"items":[{"id":"p3","pairs":[["the Blessed One","bhagavā"]]}]}',
    })
    agy_items3, _ = _parse_agy_cli_output(agy_result_stdout)
    assert len(agy_items3) == 1 and agy_items3[0]["id"] == "p3"

    agy_err_caught = False
    try:
        _parse_agy_cli_output(json.dumps({"status": "ERROR", "error": "quota exceeded"}))
    except RuntimeError:
        agy_err_caught = True
    assert agy_err_caught is True

    # 7. VPS KeyRotator (GEMINI_KEY_<N> numeric order, RPM/TPM lock, 429 per-model parking, _dead_keys sync, ModelPool)
    with tempfile.TemporaryDirectory(prefix="rotator_selftest_") as rdir:
        state_base = str(pathlib.Path(rdir) / "rate_state.json")
        saved_env = {k: os.environ.get(k) for k in ("GEMINI_KEY_1", "GEMINI_KEY_2", "GEMINI_KEY_10")}
        try:
            os.environ["GEMINI_KEY_10"] = "k10-secret"
            os.environ["GEMINI_KEY_2"] = "k2-secret"
            os.environ["GEMINI_KEY_1"] = "k1-secret"
            rot = make_rotator([], rpm_limit=2, tpm_limit=50000, state_file_override=state_base)
            assert rot._keys == ["k1-secret", "k2-secret", "k10-secret"], f"Expected numeric key order, got {rot._keys}"
            assert [rot._label(k) for k in rot._keys] == ["GEMINI_KEY_1", "GEMINI_KEY_2", "GEMINI_KEY_10"]

            assert rot.acquire(100, model="mA") == "k1-secret"
            assert rot.acquire(100, model="mA") == "k2-secret"
            assert rot.acquire(100, model="mA") == "k10-secret"

            assert rot.mark_429("k1-secret", "mA") is False
            assert rot.mark_429("k1-secret", "mA") is False
            assert rot.mark_429("k1-secret", "mA") is True
            assert _key_id("k1-secret") in rot._dead_for_model["mA"]
            assert _key_id("k1-secret") not in rot._dead_for_model.get("mB", set())

            rot.remove("k2-secret", reason="INVALID_API_KEY", model="mA")
            rot2 = make_rotator([], rpm_limit=2, tpm_limit=50000, state_file_override=state_base)
            rot2._sync_dead_keys("mA")
            assert "k2-secret" not in rot2._keys
        finally:
            for k, v in saved_env.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v

        pool = ModelPool(["model-a", "model-b"])
        rot3 = KeyRotator(["only-key"], rpm_limit=10, tpm_limit=100000, state_file_override=state_base)
        seen_models: List[str] = []

        def mock_once(provider, api_key, model, payload, system_prompt, timeout):
            seen_models.append(model)
            if model == "model-a":
                raise RuntimeError("HTTP 429 RESOURCE_EXHAUSTED")
            return [{"id": "p1", "pairs": [["ok", "tena"]]}], {"prompt_tokens": 5, "completion_tokens": 3}

        items_rot, usage_rot = call_gemini_rotated(
            rotator=rot3,
            pool=pool,
            provider="gemini",
            payload=[{"id": "p1"}],
            once_fn=mock_once,
            retry_sleep=0,
        )
        assert len(items_rot) == 1 and usage_rot["prompt_tokens"] == 5
        assert "model-a" in seen_models and seen_models[-1] == "model-b"

        # 8. Single-key cross-model rotation on RPM cap & RPD cap
        assert len(DEFAULT_GEMINI_FALLBACK_CHAIN) >= 5
        for mname in (
            "gemini-flash-lite-latest",
            "gemini-3.1-flash-lite",
            "gemini-4-hydrogen",
            "gemini-3.8-flash",
            "gemini-3.6-flash",
        ):
            assert mname in DEFAULT_MODEL_QUOTAS

        state_base2 = str(pathlib.Path(rdir) / "rate_state_1key.json")
        rot_1k = KeyRotator(["single-free-key"], rpm_limit=1, tpm_limit=100000, rpd_limit=1, state_file_override=state_base2)
        pool_1k = ModelPool(["m1", "m2"])
        k1, m1 = rot_1k.acquire_from_pool(pool_1k, 50)
        k2, m2 = rot_1k.acquire_from_pool(pool_1k, 50)
        assert k1 == "single-free-key" and k2 == "single-free-key"
        assert {m1, m2} == {"m1", "m2"}, f"Expected 1-key rotation across m1 & m2, got {m1}, {m2}"
        rpd_exhausted = False
        try:
            rot_1k.acquire_from_pool(pool_1k, 50)
        except AllKeysExhaustedError:
            rpd_exhausted = True
        assert rpd_exhausted is True, "Expected AllKeysExhaustedError once both models hit rpd=1"

    # 9. gemini-4-live quota profile & _StdlibWebSocket frame round-trip
    assert is_live_model("gemini-4-live") is True
    assert is_live_model("gemini-3.8-flash") is False
    assert DEFAULT_MODEL_QUOTAS["gemini-4-live"] == {"rpm": 60, "tpm": 60_000, "rpd": 0}

    s_cli, s_srv = socket.socketpair()
    try:
        ws_cli = _StdlibWebSocket(s_cli)
        ws_srv = _StdlibWebSocket(s_srv)

        # Short masked client -> server text frame
        ws_cli.send_text("hello live")
        assert ws_srv.recv_message() == "hello live"

        # >126-byte payload + binary (0x2) + fragmented + PING/PONG
        big_msg = json.dumps({"ok": "x" * 300})
        raw_bytes = big_msg.encode("utf-8")
        mid = 100
        # Server sends PING (0x9) first, then fragmented binary (0x2, fin=0) + continuation (0x0, fin=1)
        s_srv.sendall(bytes([0x89, 2]) + b"hi")
        s_srv.sendall(bytes([0x02, mid]) + raw_bytes[:mid])
        rem = len(raw_bytes) - mid
        s_srv.sendall(bytes([0x80, 126]) + struct.pack("!H", rem) + raw_bytes[mid:])
        assert ws_cli.recv_message() == big_msg

        # Verify client auto-replied PONG (0xA)
        b1, b2 = ws_srv._recv_exact(2)
        assert (b1 & 0x0F) == 0xA
        plen = b2 & 0x7F
        pmask = ws_srv._recv_exact(4)
        ppayload = bytes(b ^ pmask[i % 4] for i, b in enumerate(ws_srv._recv_exact(plen)))
        assert ppayload == b"hi"

        # CLOSE frame (0x8) raises RuntimeError with code & reason
        s_srv.sendall(bytes([0x88, 4]) + struct.pack("!H", 1008) + b"no")
        closed_err = False
        try:
            ws_cli.recv_message()
        except RuntimeError as exc:
            closed_err = "1008" in str(exc) and "no" in str(exc)
        assert closed_err is True
    finally:
        s_cli.close()
        s_srv.close()

    # Mock-WebSocket round-trip for _call_gemini_live_once
    s_live_cli, s_live_srv = socket.socketpair()
    orig_connect = _StdlibWebSocket.connect

    def _srv_send_text(sock: socket.socket, text: str) -> None:
        data = text.encode("utf-8")
        hdr = bytearray([0x81])
        if len(data) < 126:
            hdr.append(len(data))
        elif len(data) < 65536:
            hdr.append(126)
            hdr.extend(struct.pack("!H", len(data)))
        else:
            hdr.append(127)
            hdr.extend(struct.pack("!Q", len(data)))
        sock.sendall(bytes(hdr) + data)

    def _run_mock_live(reply_msg: Dict[str, Any]) -> Tuple[List[Dict[str, Any]], Dict[str, int]]:
        s_lcli, s_lsrv = socket.socketpair()

        def _srv() -> None:
            ws_srv_live = _StdlibWebSocket(s_lsrv)
            try:
                setup_req = json.loads(ws_srv_live.recv_message())
                assert setup_req["setup"]["model"] == "models/gemini-4-live"
                assert setup_req["setup"]["generationConfig"] == {"responseModalities": ["AUDIO"]}
                assert setup_req["setup"]["tools"][0]["functionDeclarations"][0]["name"] == "submit_alignments"
                assert setup_req["setup"]["tools"][0]["functionDeclarations"][0]["behavior"] == "BLOCKING"
                _srv_send_text(s_lsrv, json.dumps({"setupComplete": {}}))
                client_req = json.loads(ws_srv_live.recv_message())
                assert "realtimeInput" in client_req and 'Item 1 (id="p1"):' in client_req["realtimeInput"]["text"]
                _srv_send_text(s_lsrv, json.dumps(reply_msg))
            finally:
                s_lsrv.close()

        _StdlibWebSocket.connect = classmethod(lambda cls, host, port, path, timeout=120.0: cls(s_lcli))
        t = threading.Thread(target=_srv, daemon=True)
        t.start()
        try:
            return _call_gemini_live_once(
                api_key="test-key",
                model="gemini-4-live",
                payload=[{"id": "p1", "pali": "tena", "trans": "hello"}],
                system_prompt="align",
                timeout=10,
            )
        finally:
            _StdlibWebSocket.connect = orig_connect
            t.join(timeout=2)

    # 9a. Primary toolCall path
    live_items, live_usage = _run_mock_live(
        {
            "toolCall": {
                "functionCalls": [
                    {
                        "id": "c1",
                        "name": "submit_alignments",
                        "args": {"items": [{"id": "p1", "pairs": [{"trans": "hello", "pali": "tena"}]}]},
                    }
                ]
            },
            "usageMetadata": {"promptTokenCount": 12, "responseTokenCount": 8},
        }
    )
    assert live_items == [{"id": "p1", "pairs": [["hello", "tena"]]}]
    assert live_usage == {"prompt_tokens": 12, "completion_tokens": 8}

    # 9b. outputTranscription fallback path
    fb_items, fb_usage = _run_mock_live(
        {
            "serverContent": {
                "outputTranscription": {"text": '{"items":[{"id":"p1","pairs":[["hello","tena"]]}]}'},
                "turnComplete": True,
            },
            "usageMetadata": {"promptTokenCount": 15, "responseTokenCount": 9},
        }
    )
    assert fb_items == [{"id": "p1", "pairs": [["hello", "tena"]]}]
    assert fb_usage == {"prompt_tokens": 15, "completion_tokens": 9}
    assert _normalize_live_items([{"pairs": [{"trans": "hello", "pali": "tena"}]}], payload=[{"id": "p1"}]) == [
        {"id": "p1", "pairs": [["hello", "tena"]]}
    ]
    assert sorted(
        ["abh03m10.mul", "abh03m2.mul", "e0101n.mul", "s0101m.mul", "vin01m.mul"],
        key=_canonical_book_sort_key,
    ) == ["vin01m.mul", "s0101m.mul", "abh03m2.mul", "abh03m10.mul", "e0101n.mul"]
    assert _parse_json_response('<think>reasoning...</think>{"items":[{"id":"p1","pairs":[["a","b"]]}]}') == {
        "items": [{"id": "p1", "pairs": [["a", "b"]]}]
    }

    # 10. NVIDIA NIM (moonshotai/kimi-k3.1-pro) payload, SSE parser, rotator & retry tests
    assert DEFAULT_MODELS["nvidia"] == "moonshotai/kimi-k3.1-pro"
    assert DEFAULT_MODEL_QUOTAS["moonshotai/kimi-k3.1-pro"] == {"rpm": 35, "tpm": 2_000_000, "rpd": 0}
    assert is_kimi_k3_model("moonshotai/kimi-k3.1-pro") is True
    assert is_kimi_k3_model("gpt-4o-mini") is False
    assert _normalize_kimi_reasoning_effort("off") == "low"
    assert _normalize_kimi_reasoning_effort("low") == "low"
    assert _normalize_kimi_reasoning_effort("medium") == "high"
    assert _normalize_kimi_reasoning_effort("high") == "high"
    assert _normalize_kimi_reasoning_effort("xhigh") == "max"
    assert _normalize_kimi_reasoning_effort("max") == "max"

    kimi_body_low = _build_nvidia_request_body(
        "moonshotai/kimi-k3.1-pro", [{"id": "p1", "pali": "tena", "trans": "at that"}], "sys", effort="off"
    )
    assert kimi_body_low["model"] == "moonshotai/kimi-k3.1-pro"
    assert kimi_body_low["reasoning_effort"] == "low"
    assert kimi_body_low["max_tokens"] == 16384
    assert kimi_body_low["stream"] is True
    assert kimi_body_low["stream_options"] == {"include_usage": True}
    assert "temperature" not in kimi_body_low
    assert "top_p" not in kimi_body_low
    assert "chat_template_kwargs" not in kimi_body_low
    assert kimi_body_low["response_format"]["json_schema"]["strict"] is True

    kimi_body_high = _build_nvidia_request_body(
        "moonshotai/kimi-k3.1-pro", [{"id": "p1"}], "sys", effort="high"
    )
    assert kimi_body_high["reasoning_effort"] == "high"
    assert kimi_body_high["max_tokens"] == 32768

    sse_lines = [
        b'data: {"choices":[{"delta":{"role":"assistant","reasoning_content":"thinking..."}}]}\n',
        b'data: {"choices":[{"delta":{"content":"{\\"items\\":[{\\"id\\":\\"p1\\","}}]}\n',
        b'data: {"choices":[{"delta":{"content":"\\"pairs\\":[[\\"hi\\",\\"tena\\"]]}]}"},"finish_reason":"stop"}]}\n',
        b'data: {"choices":[],"usage":{"prompt_tokens":40,"completion_tokens":12}}\n',
        b"data: [DONE]\n",
    ]
    sse_content, sse_usage = _parse_sse_chat_completion(sse_lines)
    assert json.loads(sse_content) == {"items": [{"id": "p1", "pairs": [["hi", "tena"]]}]}
    assert sse_usage == {"prompt_tokens": 40, "completion_tokens": 12}

    sse_trunc_caught = False
    try:
        _parse_sse_chat_completion([
            b'data: {"choices":[{"delta":{"reasoning_content":"long..."},"finish_reason":"length"}]}\n',
            b"data: [DONE]\n",
        ])
    except json.JSONDecodeError:
        sse_trunc_caught = True
    assert sse_trunc_caught is True

    sse_err_caught = False
    try:
        _parse_sse_chat_completion([b'data: {"error":{"message":"overloaded"}}\n'])
    except RuntimeError:
        sse_err_caught = True
    assert sse_err_caught is True

    with tempfile.TemporaryDirectory(prefix="nvidia_selftest_") as nv_dir:
        nv_state = str(pathlib.Path(nv_dir) / "nv_state.json")
        saved_nv_env = {k: os.environ.get(k) for k in ("NVIDIA_KEY_1", "NVIDIA_KEY_2", "NVIDIA_API_KEY")}
        try:
            os.environ["NVIDIA_KEY_2"] = "nv-k2"
            os.environ["NVIDIA_KEY_1"] = "nv-k1"
            os.environ["NVIDIA_API_KEY"] = "nv-fallback"
            assert resolve_credentials("nvidia", "") == ("nvidia", "nv-fallback")
            nv_rot = make_rotator([], state_file_override=nv_state, provider="nvidia")
            assert nv_rot._keys == ["nv-k1", "nv-k2"]
        finally:
            for k, v in saved_nv_env.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v

        # Transient 503 + 429 retries without removing key
        nv_rot2 = KeyRotator(["nv-valid"], rpm_limit=60, tpm_limit=1_000_000, state_file_override=nv_state, provider="nvidia")
        nv_calls = {"n": 0}

        def mock_nv_once(api_key, model, payload, system_prompt, timeout, base_url, effort, use_response_format):
            import io
            nv_calls["n"] += 1
            if nv_calls["n"] == 1:
                raise urllib.error.HTTPError("https://integrate.api.nvidia.com/v1/chat/completions", 503, "Overloaded", {}, io.BytesIO(b"Overloaded"))
            if nv_calls["n"] == 2:
                raise urllib.error.HTTPError("https://integrate.api.nvidia.com/v1/chat/completions", 429, "Rate limit", {}, io.BytesIO(b"Rate limit"))
            return [{"id": "p1", "pairs": [["ok", "tena"]]}], {"prompt_tokens": 10, "completion_tokens": 5}

        nv_items, nv_usage = call_nvidia_rotated(
            rotator=nv_rot2,
            model="moonshotai/kimi-k3.1-pro",
            payload=[{"id": "p1"}],
            max_retries=3,
            once_fn=mock_nv_once,
            retry_sleep_base=0.0,
        )
        assert nv_calls["n"] == 3 and nv_rot2.remaining_key_count() == 1
        assert nv_items == [{"id": "p1", "pairs": [["ok", "tena"]]}] and nv_usage["prompt_tokens"] == 10

        # 401 removes invalid key
        nv_rot3 = KeyRotator(["nv-bad"], rpm_limit=60, tpm_limit=1_000_000, state_file_override=nv_state, provider="nvidia")

        def mock_nv_401(api_key, model, payload, system_prompt, timeout, base_url, effort, use_response_format):
            import io
            raise urllib.error.HTTPError("https://integrate.api.nvidia.com/v1/chat/completions", 401, "Unauthorized", {}, io.BytesIO(b"Unauthorized"))

        nv_401_caught = False
        try:
            call_nvidia_rotated(
                rotator=nv_rot3,
                model="moonshotai/kimi-k3.1-pro",
                payload=[{"id": "p1"}],
                max_retries=1,
                once_fn=mock_nv_401,
                retry_sleep_base=0.0,
            )
        except AllKeysExhaustedError:
            nv_401_caught = True
        assert nv_401_caught is True and nv_rot3.remaining_key_count() == 0

    assert is_neutrino_model("neutrino-2") is True
    assert is_neutrino_model("gpt-4o-mini") is False
    assert _normalize_neutrino_reasoning_effort("off") == "none"
    assert _normalize_neutrino_reasoning_effort("xhigh") == "xhigh"
    assert _normalize_neutrino_reasoning_effort("high") == "high"

    print("✓ All build_inline_nissaya_db.py self-tests passed!")
    return 0


def main() -> int:
    env_file_arg: Optional[pathlib.Path] = None
    for idx, tok in enumerate(sys.argv[1:]):
        if tok == "--env-file" and idx + 2 < len(sys.argv):
            env_file_arg = pathlib.Path(sys.argv[idx + 2])
            break
        if tok.startswith("--env-file="):
            env_file_arg = pathlib.Path(tok.split("=", 1)[1])
            break
    load_dotenv_if_present(env_file_arg)

    parser = argparse.ArgumentParser(
        description="Build server_api/db/inline_nissaya.db using AI model phrase alignment"
    )
    parser.add_argument("--db-dir", type=pathlib.Path, default=DEFAULT_DB_DIR, help="Directory containing tipitaka.db & translation_*.db")
    parser.add_argument("--out-db", type=pathlib.Path, default=None, help="Output SQLite DB path (default: <db-dir>/inline_nissaya.db)")
    parser.add_argument("--env-file", type=pathlib.Path, default=None, help="Optional path to .env file (loaded before reading GEMINI_KEY_<N>)")
    parser.add_argument("--book", default="", help="Single book code (e.g. vin01m.mul)")
    parser.add_argument("--books", default="", help="Comma-separated book codes, or 'preset' for all books in canonical order")
    parser.add_argument("--scope", choices=["mula", "att", "tik", "all"], default="", help="Book scope when --book/--books omitted")
    parser.add_argument("--chapter", default="0", help="Chapter index, comma-separated indices, or 'all'")
    parser.add_argument("--lang", default="en", help="Language code or comma-separated codes (e.g. en,vi)")
    parser.add_argument("--para-start", type=int, default=None, help="Optional starting paragraph index")
    parser.add_argument("--para-end", type=int, default=None, help="Optional ending paragraph index")
    parser.add_argument("--provider", choices=["gemini", "vertex", "openrouter", "openai", "nvidia", "agy"], default=DEFAULT_PROVIDER)
    parser.add_argument("--model", default="", help="Single model name (overrides fallback chain)")
    parser.add_argument("--models", default="", help="Comma-separated Gemini fallback model chain")
    parser.add_argument("--effort", choices=["off", "low", "medium", "high", "xhigh", "max"], default="low", help="Reasoning effort for --provider agy, --provider nvidia (low/high/max), or local --base-url servers (default: low)")
    parser.add_argument("--timeout", type=int, default=None, help="Per-request HTTP timeout in seconds (default: 180 for nvidia, 120 otherwise; use 600 for local Colab llama-server)")
    parser.add_argument("--api-key", default="", help="Single explicit API key")
    parser.add_argument("--api-keys", default="", help="Comma-separated API keys (overrides GEMINI_KEY_<N> / NVIDIA_KEY_<N>)")
    parser.add_argument("--rpm-limit", type=int, default=None, help="Override per-key RPM limit (default: per-model free-tier profile)")
    parser.add_argument("--tpm-limit", type=int, default=None, help="Override per-key TPM limit (default: per-model free-tier profile)")
    parser.add_argument("--rpd-limit", type=int, default=None, help="Override per-key RPD limit (default: per-model free-tier profile)")
    parser.add_argument("--wait-for-rpd-reset", action="store_true", help="Sleep until midnight PT when all models hit daily RPD, then resume automatically")
    parser.add_argument("--log-dir", type=pathlib.Path, default=None, help="Optional directory to save AI response logs")
    parser.add_argument("--base-url", default="", help="Optional custom OpenAI-compatible base URL (e.g. http://localhost:11434/v1 for local Ollama/vLLM)")
    parser.add_argument("--batch-size", type=int, default=10, help="Sentences per AI API call (default: 10)")
    parser.add_argument("--workers", type=int, default=1, help="Concurrent chapter workers (default: 1)")
    parser.add_argument("--max-retries", type=int, default=None, help="Max retries on 429/5xx errors (default: 8 for nvidia, 3 otherwise)")
    parser.add_argument("--force", "--overwrite", dest="force", action="store_true", help="Re-align even if already stored in inline_nissaya.db")
    parser.add_argument("--dry-run", action="store_true", help="Estimate chapters, sentences, tokens, and cost without API calls")
    parser.add_argument("--status", action="store_true", help="Show summary of aligned data in inline_nissaya.db")
    parser.add_argument("--export-batch-jsonl", type=pathlib.Path, default=None, help="Export Gemini Batch API JSONL file")
    parser.add_argument("--import-batch-jsonl", type=pathlib.Path, default=None, help="Import Gemini Batch API JSONL results into inline_nissaya.db")
    parser.add_argument("--self-test", action="store_true", help="Run built-in unit tests")
    args = parser.parse_args()

    if args.self_test:
        return run_self_test()

    out_db_path = args.out_db or (args.db_dir / "inline_nissaya.db")

    if args.status:
        return print_status(out_db_path)

    if args.import_batch_jsonl:
        model = args.model or DEFAULT_MODELS.get(args.provider, DEFAULT_MODELS["gemini"])
        stats = import_gemini_batch_jsonl(
            args.db_dir, out_db_path, args.import_batch_jsonl, model=model, provider=args.provider
        )
        print(
            f"✓ Imported Gemini Batch results into {out_db_path}: "
            f"chapters_saved={stats['chapters_saved']}, "
            f"validated={stats['sentences_validated']}, rejected={stats['sentences_rejected']}"
        )
        return 0

    langs = [l.strip().lower() for l in args.lang.split(",") if l.strip()]
    if not langs:
        print("Error: specify at least one --lang", file=sys.stderr)
        return 1

    books_filter: Optional[List[str]] = None
    preset_mode = False
    if args.books.strip().lower() == "preset":
        preset_mode = True
    elif args.book or args.books:
        raw_books = [b.strip() for b in (args.books or args.book).split(",") if b.strip()]
        books_filter = raw_books
    elif not args.scope:
        print("Error: specify --book <code|...>, --books preset|<list>, or --scope mula|att|tik|all", file=sys.stderr)
        return 1

    chapters_filter: Optional[List[int]] = None
    if args.chapter.strip().lower() != "all":
        chapters_filter = [int(c.strip()) for c in args.chapter.split(",") if c.strip()]

    targets: List[Tuple[str, int, str]] = []
    for lang in langs:
        pairs = list_target_chapters(
            args.db_dir,
            lang,
            books_filter=books_filter,
            scope=args.scope or None,
            chapters_filter=chapters_filter,
            preset_order=True,
        )
        for bcode, cidx in pairs:
            targets.append((bcode, cidx, lang))

    if not targets:
        print("No matching chapters found.", file=sys.stderr)
        return 1

    if args.export_batch_jsonl:
        reqs, sents = export_gemini_batch_jsonl(
            args.db_dir,
            out_db_path,
            targets,
            args.export_batch_jsonl,
            batch_size=args.batch_size,
            force=args.force,
        )
        print(
            f"✓ Exported {reqs} Gemini Batch API requests ({sents} sentences) to {args.export_batch_jsonl}"
        )
        return 0

    if args.dry_run:
        conn = init_inline_nissaya_db(out_db_path)
        dpd = DpdGlossaryLookup(args.db_dir)
        total_sents = 0
        pending_sents = 0
        cached_chaps = 0
        est_input_chars = 0
        est_output_chars = 0

        for bcode, cidx, lang in targets:
            raw_paras = load_chapter_sentences(
                args.db_dir,
                bcode,
                cidx,
                lang,
                para_start=args.para_start,
                para_end=args.para_end,
                dpd_lookup=dpd,
            )
            existing = None if args.force else read_existing_pack(conn, bcode, cidx, lang)
            existing_ids = set()
            if existing and isinstance(existing.get("paragraphs"), dict):
                for pk, slist in existing["paragraphs"].items():
                    for it in slist:
                        if isinstance(it, dict) and it.get("source") == "ai":
                            existing_ids.add(f"p{pk}_l{it.get('line')}")

            chap_total = 0
            chap_pending = 0
            for slist in raw_paras.values():
                for s in slist:
                    chap_total += 1
                    if s["id"] not in existing_ids:
                        chap_pending += 1
                        gloss_len = len(json.dumps(s.get("dpd_glossary") or {}, ensure_ascii=False))
                        est_input_chars += len(s["pali"]) + len(s["trans"]) + gloss_len + 60
                        est_output_chars += int((len(s["pali"]) + len(s["trans"])) * 1.45) + 40
            total_sents += chap_total
            pending_sents += chap_pending
            if chap_total > 0 and chap_pending == 0:
                cached_chaps += 1

        conn.close()
        est_batches = (pending_sents + args.batch_size - 1) // args.batch_size if pending_sents else 0
        est_in_tok = int((est_input_chars + est_batches * len(SYSTEM_PROMPT)) / 3.8)
        est_out_tok = int(est_output_chars / 3.8)
        # Gemini 2.5/3 Flash-Lite rough pricing ($0.10 / 1M in, $0.40 / 1M out; Batch API 50% off)
        est_usd_rt = (est_in_tok / 1_000_000) * 0.10 + (est_out_tok / 1_000_000) * 0.40
        est_usd_batch = est_usd_rt * 0.5

        print(f"DRY RUN — target DB: {out_db_path}")
        print(f"  Chapters matched   : {len(targets)} ({cached_chaps} already aligned in DB)")
        print(f"  Sentences total    : {total_sents} ({pending_sents} pending AI alignment)")
        print(f"  Estimated API calls: {est_batches} (batch_size={args.batch_size})")
        print(f"  Estimated tokens   : ~{est_in_tok:,} input / ~{est_out_tok:,} output")
        print(f"  Est. Flash-Lite USD: ~${est_usd_rt:.4f} real-time  |  ~${est_usd_batch:.4f} Gemini Batch API (50% off)")
        if args.provider == "nvidia":
            print(f"  NVIDIA NIM free    : $0.00 (up to 40 RPM, unlimited RPD on {args.model or DEFAULT_MODELS['nvidia']})")
        return 0

    if args.timeout is not None:
        effective_timeout = args.timeout
    elif is_neutrino_model(args.model or ""):
        effective_timeout = 360 if args.effort in ("high", "xhigh", "max") else 180
    else:
        effective_timeout = 180 if args.provider == "nvidia" else 120
    effective_max_retries = args.max_retries if args.max_retries is not None else (8 if args.provider == "nvidia" else 3)

    rotator: Optional[KeyRotator] = None
    model_pool: Optional[ModelPool] = None
    provider = args.provider
    api_key = ""

    if provider in ("gemini", "vertex") and not args.base_url:
        explicit_keys = [
            k.strip() for k in (args.api_keys or args.api_key).split(",") if k.strip()
        ]
        try:
            rotator = make_rotator(
                explicit_keys,
                rpm_limit=args.rpm_limit,
                tpm_limit=args.tpm_limit,
                rpd_limit=args.rpd_limit,
            )
        except RuntimeError as exc:
            print(f"Error: {exc}", file=sys.stderr)
            return 1
        if args.models:
            chain = [m.strip() for m in args.models.split(",") if m.strip()]
        elif args.model:
            chain = [args.model.strip()]
        else:
            chain = list(DEFAULT_GEMINI_FALLBACK_CHAIN)
        model_pool = ModelPool(chain)
        model = chain[0]
        api_key = "rotated"
        effort = ""
    elif provider == "nvidia":
        explicit_keys = [
            k.strip() for k in (args.api_keys or args.api_key).split(",") if k.strip()
        ]
        try:
            rotator = make_rotator(
                explicit_keys,
                rpm_limit=args.rpm_limit,
                tpm_limit=args.tpm_limit,
                rpd_limit=args.rpd_limit,
                provider="nvidia",
            )
        except RuntimeError as exc:
            print(f"Error: {exc}", file=sys.stderr)
            return 1
        model = args.model or DEFAULT_MODELS["nvidia"]
        api_key = "rotated"
        if is_kimi_k3_model(model):
            if args.effort == "off":
                print(
                    f"[NVIDIA] {model} always uses thinking mode; mapping --effort off -> low.",
                    file=sys.stderr,
                )
            effort = _normalize_kimi_reasoning_effort(args.effort)
        else:
            effort = args.effort
    else:
        provider, api_key = resolve_credentials(args.provider, args.api_key)
        if provider == "agy":
            if not resolve_agy_binary():
                print("Error: 'agy' CLI not found in PATH or ~/.local/bin/agy.", file=sys.stderr)
                return 1
        elif not api_key and not args.base_url:
            print(
                f"Error: No API key found for provider '{provider}'. "
                "Pass --api-key, --base-url (for local Ollama/vLLM), --provider agy, or set GEMINI_API_KEY / OPENROUTER_API_KEY / OPENAI_API_KEY.",
                file=sys.stderr,
            )
            return 1
        model = args.model or DEFAULT_MODELS.get(provider, DEFAULT_MODELS["gemini"])
        effort = args.effort if (provider == "agy" or args.base_url) else ""

    out_conn = init_inline_nissaya_db(out_db_path)
    dpd_lookup = DpdGlossaryLookup(args.db_dir)
    db_lock = threading.Lock()

    t0 = time.time()
    effort_info = f", effort={effort}" if effort else ""
    if rotator and model_pool:
        rot_info = f", keys={rotator.remaining_key_count()}, models={model_pool.remaining()}"
    elif rotator:
        rot_info = f", keys={rotator.remaining_key_count()}"
    else:
        rot_info = ""
    print(
        f"Aligning {len(targets)} chapter(s) -> {out_db_path} "
        f"[provider={provider}, model={model}{effort_info}{rot_info}, batch={args.batch_size}, workers={args.workers}, dpd_glossary={'on' if dpd_lookup.enabled else 'off'}]"
    )
    if rotator and model_pool:
        for mname in model_pool.remaining():
            mrpm, mtpm, mrpd = _limits_for_model(mname, args.rpm_limit, args.tpm_limit, args.rpd_limit, provider=provider)
            print(f"  [quota-profile] {mname:<26} RPM={mrpm:<3} TPM={mtpm:<7} RPD={mrpd or 'unlimited'}")
    elif rotator:
        mrpm, mtpm, mrpd = _limits_for_model(model, args.rpm_limit, args.tpm_limit, args.rpd_limit, provider=provider)
        print(f"  [quota-profile] {model:<26} RPM={mrpm:<3} TPM={mtpm:<7} RPD={mrpd or 'unlimited'}")

    totals = {
        "aligned_chaps": 0,
        "cached_chaps": 0,
        "failed_chaps": 0,
        "aligned_sents": 0,
        "repaired_sents": 0,
        "failed_sents": 0,
        "prompt_tokens": 0,
        "completion_tokens": 0,
    }

    def _run_one(target: Tuple[str, int, str]) -> Dict[str, Any]:
        bcode, cidx, lang = target
        return align_chapter_with_ai(
            db_dir=args.db_dir,
            out_conn=out_conn,
            db_lock=db_lock,
            book_code=bcode,
            chapter_index=cidx,
            lang=lang,
            provider=provider,
            api_key=api_key,
            model=model,
            batch_size=args.batch_size,
            force=args.force,
            para_start=args.para_start,
            para_end=args.para_end,
            max_retries=effective_max_retries,
            dpd_lookup=dpd_lookup,
            base_url=args.base_url,
            effort=effort,
            rotator=rotator,
            model_pool=model_pool,
            log_dir=args.log_dir,
            wait_for_rpd_reset=args.wait_for_rpd_reset,
            timeout=effective_timeout,
        )

    workers = max(1, min(16, int(args.workers or 1)))
    done = 0
    quota_stopped = False
    if workers == 1:
        for t in targets:
            try:
                res = _run_one(t)
            except Exception as exc:
                res = {
                    "book": t[0],
                    "chapter": t[1],
                    "lang": t[2],
                    "status": f"error: {exc}",
                    "total": 0,
                    "aligned": 0,
                    "repaired": 0,
                    "failed": 0,
                    "prompt_tokens": 0,
                    "completion_tokens": 0,
                }
                if _is_quota_or_auth_error(exc):
                    quota_stopped = True
            done += 1
            _record_and_log(res, done, len(targets), totals)
            if quota_stopped:
                print("  [stop] Quota/auth limit reached — stopping early (all completed batches are saved in inline_nissaya.db).", file=sys.stderr)
                break
    else:
        with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
            futs = {pool.submit(_run_one, t): t for t in targets}
            for fut in concurrent.futures.as_completed(futs):
                bcode, cidx, lang = futs[fut]
                done += 1
                try:
                    res = fut.result()
                except Exception as exc:
                    res = {
                        "book": bcode,
                        "chapter": cidx,
                        "lang": lang,
                        "status": f"error: {exc}",
                        "total": 0,
                        "aligned": 0,
                        "repaired": 0,
                        "failed": 0,
                        "prompt_tokens": 0,
                        "completion_tokens": 0,
                    }
                    if _is_quota_or_auth_error(exc):
                        quota_stopped = True
                _record_and_log(res, done, len(targets), totals)
                if quota_stopped:
                    for pending_fut in futs:
                        pending_fut.cancel()
                    print("  [stop] Quota/auth limit reached — cancelling remaining chapters (all completed batches are saved in inline_nissaya.db).", file=sys.stderr)
                    break

    out_conn.close()
    elapsed = time.time() - t0
    summary = (
        f"Done in {elapsed:.1f}s | aligned_chapters={totals['aligned_chaps']} "
        f"cached={totals['cached_chaps']} errors={totals['failed_chaps']} | "
        f"sentences_aligned={totals['aligned_sents']} repaired={totals['repaired_sents']} "
        f"failed={totals['failed_sents']} | "
        f"tokens={totals['prompt_tokens']:,}in/{totals['completion_tokens']:,}out"
    )
    print(f"\n✓ {summary}")
    if quota_stopped:
        send_telegram(
            f"<b>build_inline_nissaya_db STOPPED (quota/keys exhausted)</b>\n"
            f"Lang: {args.lang}\n{summary}"
        )
        return 1
    send_telegram(
        f"<b>build_inline_nissaya_db finished</b>\n"
        f"Lang: {args.lang}\n{summary}"
    )
    return 0


def _record_and_log(res: Dict[str, Any], done: int, total: int, totals: Dict[str, int]) -> None:
    st = res.get("status", "")
    if st == "cached":
        totals["cached_chaps"] += 1
    elif st == "aligned":
        totals["aligned_chaps"] += 1
    elif st != "empty":
        totals["failed_chaps"] += 1

    totals["aligned_sents"] += int(res.get("newly_aligned", 0) or 0)
    totals["repaired_sents"] += int(res.get("repaired", 0) or 0)
    totals["failed_sents"] += int(res.get("failed", 0) or 0)
    totals["prompt_tokens"] += int(res.get("prompt_tokens", 0) or 0)
    totals["completion_tokens"] += int(res.get("completion_tokens", 0) or 0)

    print(
        f"  [{done}/{total}] {res['book']} ch{res['chapter']} ({res['lang']}): {st} | "
        f"aligned={res.get('aligned', 0)}/{res.get('total', 0)} "
        f"(repaired={res.get('repaired', 0)}, failed={res.get('failed', 0)})"
    )


if __name__ == "__main__":
    raise SystemExit(main())
