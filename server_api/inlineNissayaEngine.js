'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const Database = require('better-sqlite3');
const { convertAnyToRoman } = require('./transliterate');
const {
  readChapterSentences,
  readChapterTranslationPack,
  hasChapterTransPack,
} = require('./tipitakaCoreHelper');
const { LANG_MAP, getTranslationEngine } = require('./translationEngine');

const MAX_PACK_CACHE = 128;
const MAX_DPD_GLOSS_CACHE = 8000;
const DEFAULT_GEMINI_MODEL = 'gemini-flash-lite-latest';
const DEFAULT_OPENROUTER_MODEL = 'google/gemini-2.5-flash-lite';
const DEFAULT_OPENAI_MODEL = 'gpt-4o-mini';

const SYSTEM_PROMPT = `You are a scholarly Pāḷi-to-Translation phrase aligner for the Chaṭṭha Saṅgāyana Tipiṭaka (Inline Nissaya mode).
You will receive a JSON array of already-translated canonical sentences. Each item has:
- \`id\`: unique sentence identifier
- \`pali\`: the exact Roman Pāḷi sentence
- \`trans\`: the exact translation sentence in the target language
- \`dpd_glossary\`: Digital Pāḷi Dictionary (DPD) definitions for the Pāḷi words in \`pali\`.

CRITICAL RULES:
1. DO NOT re-translate, rewrite, reorder, add, or omit ANY words or punctuation in \`trans\`. Joining all target phrases \`pair[0]\` in order MUST reconstruct \`trans\` verbatim.
2. ALIGN BY MEANING USING \`dpd_glossary\`, NEVER BY WORD POSITION! Pāḷi word order (SOV) differs from English/modern translations (SVO). NEVER blindly zip word 1 to word 1, word 2 to word 2!
3. Segment \`trans\` into natural, meaningful short phrases (1–7 words each) in the exact order they appear in \`trans\`, and pair each phrase with the EXACT Pāḷi word(s) from \`pali\` that express its meaning (lowercase Roman Pāḷi, NO punctuation or quotes).
4. NEVER pair a standalone article, auxiliary, or bare preposition ("The", "a", "who", "has", "from", "is", "at") by itself with a Pāḷi content noun/verb. Keep articles/prepositions attached to the noun/verb phrase they belong to (e.g. ["from the Sakyan clan,", "sakyakulā"], ["is dwelling", "viharati"]).
5. If a Pāḷi discourse particle (e.g. \`khalu\`, \`bho\`, \`kho\`, \`ti\`, \`ca\`) is NOT translated in \`trans\`, simply omit it — NEVER force it onto an unrelated translation word!
6. If a target phrase (e.g. section number "1." or bridging words) has no counterpart in \`pali\`, pair it with \`""\`.
7. Every non-empty Pāḷi span \`pair[1]\` MUST come verbatim from \`pali\` (keep compounds intact).

EXAMPLE INPUT:
[{"id":"ex1","pali":"Tena kho pana samayena bhagavā rājagahe viharati veḷuvane kalandakanivāpe.","trans":"Now at that time the Blessed One was dwelling at Rājagaha, in the Bamboo Grove, the Squirrels’ Feeding Ground.","dpd_glossary":{"tena":"by that; at that","kho":"indeed; truly","pana":"now; then; moreover","samayena":"at the time","bhagavā":"Blessed One; Fortunate One","rājagahe":"in Rājagaha","viharati":"lives; dwells; stays","veḷuvane":"in the Bamboo Grove [veḷu + vana]","kalandakanivāpe":"at the Squirrels' Feeding Ground [kalandaka + nivāpa]"}}]

EXAMPLE OUTPUT:
{"items":[{"id":"ex1","pairs":[["Now","pana"],["at that time","tena samayena"],["the Blessed One","bhagavā"],["was dwelling","viharati"],["at Rājagaha,","rājagahe"],["in the Bamboo Grove,","veḷuvane"],["the Squirrels’ Feeding Ground.","kalandakanivāpe"]]}]}

Return ONLY valid JSON matching:
{"items": [{"id": "...", "pairs": [["target phrase", "pali phrase"], ...]}]}`;

const REPAIR_SYSTEM_PROMPT = `You are repairing failed Pāḷi-to-Translation phrase alignments for the Chaṭṭha Saṅgāyana Tipiṭaka.
Each input item includes \`id\`, \`pali\`, \`trans\`, \`dpd_glossary\`, \`previous_error\`, and \`previous_pairs\`.

FIX THE EXACT ERROR:
1. Concatenating all \`pair[0]\` in order MUST match every single word of \`trans\` verbatim — zero missing, duplicated, altered, or reordered words.
2. Match each phrase strictly by MEANING using \`dpd_glossary\` — NEVER zip words sequentially by position, and NEVER pair bare function words ("The", "who", "has", "from", "is", "at") with Pāḷi content nouns/verbs!
3. Every non-empty \`pair[1]\` MUST be copied verbatim (lowercase, stripped of punctuation/quotes) from \`pali\` — omit untranslated Pāḷi particles instead of forcing them onto wrong words.
4. Return ONLY valid JSON matching:
{"items": [{"id": "...", "pairs": [["target phrase", "pali phrase"], ...]}]}`;

const STANDALONE_FUNCTION_WORDS = new Set([
  'the', 'a', 'an', 'of', 'at', 'in', 'on', 'to', 'for', 'by', 'from', 'into', 'upon',
  'is', 'was', 'are', 'were', 'be', 'been', 'being', 'has', 'have', 'had', 'do', 'does', 'did',
  'will', 'would', 'shall', 'should', 'can', 'could', 'may', 'might', 'must',
  'who', 'whom', 'whose', 'which', 'that', 'this', 'these', 'those', 'it', 'its', 'and', 'or', 'as',
  'của', 'các', 'những', 'là', 'đang', 'đã', 'sẽ', 'được', 'bị', 'về', 'từ', 'trong', 'tại', 'ở',
  'der', 'die', 'das', 'den', 'dem', 'des', 'ein', 'eine', 'le', 'la', 'les', 'un', 'une', 'el', 'los', 'las',
]);

const PALI_FUNCTION_TOKENS = new Set([
  'ca', 'vā', 'pi', 'api', 'na', 'no', 'mā', 'hi', 'tu', 'so', 'sā', 'taṃ', 'yaṃ', 'yo', 'yā',
  'te', 'me', 'ce', 'iti', 'ti', 'eva', 'kho', 'khalu', 'pana', 'atha', 'saddhiṃ', 'saha',
  'sace', 'yadi', 'yathā', 'tathā', 'tena', 'yena', 'idha', 'tatra', 'tattha', 'ettha',
  'hoti', 'atthi', 'ahosi', 'bhavati', 'honti', 'santi', 'natthi', 'nāma', 'bho', 'bhante',
  'imā', 'imaṃ', 'ayaṃ', 'idaṃ', 'eso', 'esā', 'etaṃ', 'tassa', 'yassa', 'tesaṃ', 'yesaṃ',
]);

function stripDiacritics(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function normalizePaliWord(word) {
  return String(word || '')
    .toLowerCase()
    .replace(/[ṁ]/g, 'ṃ')
    .replace(/^[^a-zāīūṅñṭḍṇḷṃ]+|[^a-zāīūṅñṭḍṇḷṃ]+$/g, '');
}

function normalizeTargetWords(text) {
  const s = String(text || '')
    .toLowerCase()
    .replace(/[ṁ]/g, 'ṃ')
    .replace(/['’`]/g, '')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
  return s ? s.split(/\s+/).filter(Boolean) : [];
}

function cleanBookCode(bookCode) {
  let clean = String(bookCode || '').trim().replace(/\.xml$/i, '');
  const chapSuffixMatch = clean.match(/^(.*?\.(?:mul|att|tik|nrf))(\d+)$/i);
  if (chapSuffixMatch) clean = chapSuffixMatch[1];
  return clean;
}

function normalizeLangCode(lang) {
  const low = String(lang || '').trim().toLowerCase();
  if (!low) return 'en';
  if (LANG_MAP && LANG_MAP[low]) return low;
  return low;
}

function decodeZlibOrText(raw) {
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'string') return raw;
  if (Buffer.isBuffer(raw)) {
    try {
      return zlib.inflateSync(raw).toString('utf8');
    } catch (_) {
      return raw.toString('utf8');
    }
  }
  return String(raw);
}

function tokenizePaliSentence(paliSent) {
  const tokens = [];
  const rawParts = String(paliSent || '').trim().split(/\s+/).filter(Boolean);
  for (let i = 0; i < rawParts.length; i++) {
    const raw = rawParts[i];
    const clean = normalizePaliWord(raw);
    if (!clean || /^\d+$/.test(clean)) continue;
    tokens.push({
      index: tokens.length,
      raw,
      clean,
      folded: stripDiacritics(clean),
    });
  }
  return tokens;
}

function parseMyNissayaPairs(rawText) {
  const input = String(rawText || '').trim();
  if (!input) return [];

  const segments = input.split('|');
  const pairs = [];

  for (const seg of segments) {
    const trimmed = seg.trim();
    if (!trimmed) continue;

    let sepIdx = trimmed.indexOf(':');
    if (sepIdx <= 0) {
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx > 0) sepIdx = eqIdx;
    }

    if (sepIdx > 0) {
      const left = trimmed.slice(0, sepIdx).trim();
      const right = trimmed.slice(sepIdx + 1).trim();
      if (!right) {
        pairs.push([trimmed, '']);
        continue;
      }
      const cleanLeft = left
        .replace(/^[။၊“‘"'(\[]+/, '')
        .replace(/[။၊”’"')\]=]+$/, '')
        .trim();
      let romanPali = convertAnyToRoman(cleanLeft)
        .replace(/[ṁṀ]/g, 'ṃ')
        .replace(/[.,;:!?…"'“”‘’()\[\]{}]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();

      if (/^\d+$/.test(romanPali)) {
        romanPali = '';
      }
      pairs.push([right, romanPali]);
    } else {
      pairs.push([trimmed, '']);
    }
  }

  return pairs;
}

function cleanPaliSpan(paliSpan) {
  return String(paliSpan || '')
    .toLowerCase()
    .replace(/[ṁ]/g, 'ṃ')
    .replace(/[.,;:!?…"'“”‘’()\[\]{}—–]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractDpdCompactGloss(rawDefi) {
  let html = decodeZlibOrText(rawDefi);
  if (!html) return '';
  if (html.startsWith('@{')) {
    const endMeta = html.indexOf('}@');
    if (endMeta !== -1) html = html.slice(endMeta + 2);
  }
  const match = html.match(/<div\s+class=["']?dpd["']?[^>]*>[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/i);
  let body = match ? match[1] : html;
  body = body
    .replace(/<span\s+class=["']?gray["']?[^>]*>[\s\S]*?<\/span>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[✔✘✓✗●•]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (body.length > 100) {
    body = body.slice(0, 97).replace(/[ ;,]+$/, '') + '…';
  }
  return body;
}

function computeAlignmentMetrics(paliSent, origTrans, pairs) {
  const validPairs = Array.isArray(pairs) ? pairs : [];
  const reconstructed = validPairs
    .map((p) => (Array.isArray(p) && p[0] ? String(p[0]).trim() : ''))
    .filter(Boolean)
    .join(' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .trim();

  const origWords = normalizeTargetWords(origTrans);
  const reconWords = normalizeTargetWords(reconstructed);
  const exactWordsMatch =
    origWords.length === reconWords.length &&
    origWords.every((w, idx) => w === reconWords[idx]);

  const paliSentWords = normalizeTargetWords(paliSent).filter((w) => !/^\d+$/.test(w));
  const paliNormBlob = paliSentWords.map(stripDiacritics).join(' ');
  let paliTokensTotal = 0;
  let paliTokensGrounded = 0;

  for (const p of validPairs) {
    if (!Array.isArray(p) || p.length < 2 || !p[1]) continue;
    for (const pw of normalizeTargetWords(String(p[1]))) {
      if (!pw || /^\d+$/.test(pw)) continue;
      paliTokensTotal++;
      const folded = stripDiacritics(pw);
      const stem = folded.length >= 5 ? folded.slice(0, -1) : folded;
      if (paliNormBlob.includes(folded) || (stem.length >= 4 && paliNormBlob.includes(stem))) {
        paliTokensGrounded++;
      }
    }
  }

  const paliGroundedPct =
    paliTokensTotal === 0 ? 100.0 : Number(((paliTokensGrounded / paliTokensTotal) * 100).toFixed(1));

  let totalTargetWords = 0;
  let alignedTargetWords = 0;
  let nonEmptyPairs = 0;
  const badFunctionPairs = [];
  let maxUnalignedRun = 0;
  let curUnalignedRun = 0;

  for (const p of validPairs) {
    if (!Array.isArray(p) || !p[0]) continue;
    const words = normalizeTargetWords(String(p[0]));
    totalTargetWords += words.length;
    const pClean = cleanPaliSpan(p[1]);
    if (pClean) {
      alignedTargetWords += words.length;
      nonEmptyPairs++;
      curUnalignedRun = 0;
      if (words.length === 1 && STANDALONE_FUNCTION_WORDS.has(words[0])) {
        const pToks = normalizeTargetWords(pClean).filter((pt) => !/^\d+$/.test(pt));
        if (pToks.some((pt) => pt.length >= 4 && !PALI_FUNCTION_TOKENS.has(pt))) {
          badFunctionPairs.push(`'${p[0]}' -> '${pClean}'`);
        }
      }
    } else {
      curUnalignedRun += words.length;
      if (curUnalignedRun > maxUnalignedRun) maxUnalignedRun = curUnalignedRun;
    }
  }

  const coverage =
    totalTargetWords === 0
      ? (validPairs.length > 0 ? 1 : 0)
      : Number((alignedTargetWords / totalTargetWords).toFixed(3));

  const badFuncCount = badFunctionPairs.length;
  const zipSuspected =
    badFuncCount >= 2 || (nonEmptyPairs >= 3 && badFuncCount / Math.max(1, nonEmptyPairs) > 0.2);
  const tailCollapse =
    totalTargetWords >= 10 &&
    paliSentWords.length >= 6 &&
    nonEmptyPairs >= 5 &&
    maxUnalignedRun >= 8;

  let passed = true;
  let errorReason = '';
  if (!exactWordsMatch) {
    passed = false;
    errorReason = 'Reconstructed target text did not match `trans` word-for-word.';
  } else if (paliGroundedPct < 65.0) {
    passed = false;
    errorReason = `Pali grounding too low (${paliGroundedPct}% < 65%). Use exact Pali words from \`pali\`.`;
  } else if (zipSuspected) {
    passed = false;
    errorReason = `Detected positional word-by-word zipping / bad function-word pairing (${badFunctionPairs.slice(0, 4).join(', ')}). Pair natural multi-word phrases strictly by MEANING using \`dpd_glossary\`, never by word position!`;
  } else if (tailCollapse) {
    passed = false;
    errorReason = `Detected unaligned collapse (${maxUnalignedRun} consecutive target words left unaligned while earlier words were zipped). Align the ENTIRE sentence by meaning using \`dpd_glossary\`.`;
  }

  return {
    exactWordsMatch,
    paliGroundedPct,
    coverage,
    badFunctionPairs: badFuncCount,
    maxUnalignedRun,
    passed,
    errorReason,
  };
}

function sanitizePairs(candidatePairs) {
  if (!Array.isArray(candidatePairs)) return [];
  return candidatePairs
    .filter((p) => Array.isArray(p) && p.length >= 1 && String(p[0] || '').trim())
    .map((p) => [String(p[0]).trim(), cleanPaliSpan(p[1])]);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const GEMINI_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    items: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          id: { type: 'STRING' },
          pairs: {
            type: 'ARRAY',
            items: {
              type: 'ARRAY',
              items: { type: 'STRING' },
            },
          },
        },
        required: ['id', 'pairs'],
      },
    },
  },
  required: ['items'],
};

function isGemmaModel(model) {
  return String(model || '').toLowerCase().includes('gemma');
}

function parseJsonResponse(text) {
  let s = String(text || '').trim();
  if (!s) return {};
  const fenceMatch = s.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenceMatch) s = fenceMatch[1].trim();
  if (!s.startsWith('{')) {
    const first = s.indexOf('{');
    const last = s.lastIndexOf('}');
    if (first !== -1 && last > first) {
      s = s.slice(first, last + 1).trim();
    }
  }
  try {
    return JSON.parse(s);
  } catch (_) {
    const cleaned = s.replace(/,\s*([}\]])/g, '$1');
    return JSON.parse(cleaned);
  }
}

function isRetryableHttpError(err) {
  const msg = String(err?.message || '');
  return (
    err instanceof SyntaxError ||
    /\bHTTP (429|500|502|503|504)\b/.test(msg) ||
    /ECONNRESET|ETIMEDOUT|fetch failed/i.test(msg)
  );
}

class InlineNissayaEngine {
  constructor(options = {}) {
    this.dbDir = options.dbDir || path.join(__dirname, 'db');
    this.dbPath = options.dbPath || null;
    this.dbTipitaka = options.dbTipitaka || null;
    this.paliSentDb = options.paliSentDb || null;
    this.getPaliSentDb = options.getPaliSentDb || null;
    this.translationEngine = options.translationEngine || null;
    this.resolveDbPath = options.resolveDbPath || ((f) => this._defaultResolveDbPath(f));

    this.db = null;
    this.resolvedDbPath = null;
    this.dictDb = null;
    this._dictChecked = false;
    this._dpdSourceId = 0;
    this._splitterSourceId = 1;
    this._stmtDpdEntries = null;
    this._stmtDpdSyns = null;

    // Bounded LRU caches (only aligned 'ai' / 'prebuilt' packs are cached in RAM)
    this.packCache = new Map(); // <= MAX_PACK_CACHE (128)
    this.dpdGlossCache = new Map(); // <= MAX_DPD_GLOSS_CACHE (8000)
    this._pendingEnhanceJobs = new Map();

    this._stmtGet = null;
    this._stmtUpsert = null;
    this._stmtStatsByLang = null;

    this.init();
  }

  _defaultResolveDbPath(filename) {
    const candidates = [];
    if (process.env.USER_DATA_PATH) {
      candidates.push(path.join(process.env.USER_DATA_PATH, 'db', filename));
      candidates.push(path.join(process.env.USER_DATA_PATH, filename));
    }
    if (process.env.DB_DIR) {
      candidates.push(path.join(process.env.DB_DIR, filename));
    }
    candidates.push(path.join(this.dbDir, filename));
    candidates.push(path.join(__dirname, 'db', filename));
    const found = candidates.find((p) => fs.existsSync(p));
    return found ? path.resolve(found) : null;
  }

  init() {
    this._initDb();
  }

  _initDb() {
    if (this.db) return;
    const explicitPath = this.dbPath || process.env.INLINE_NISSAYA_DB_PATH;
    const targetPath = explicitPath
      ? path.resolve(explicitPath)
      : path.join(this.dbDir, 'inline_nissaya.db');
    this.resolvedDbPath = targetPath;

    try {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      const db = new Database(targetPath);
      db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        PRAGMA temp_store = MEMORY;
        PRAGMA busy_timeout = 5000;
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
        );
        CREATE INDEX IF NOT EXISTS idx_inline_nissaya_lang ON inline_nissaya_packs(lang, book_code);
      `);

      // Safe schema migration if an existing DB was created before metadata columns were added
      const cols = new Set(db.prepare('PRAGMA table_info(inline_nissaya_packs)').all().map((c) => c.name));
      if (!cols.has('model')) {
        db.exec("ALTER TABLE inline_nissaya_packs ADD COLUMN model TEXT NOT NULL DEFAULT ''");
      }
      if (!cols.has('provider')) {
        db.exec("ALTER TABLE inline_nissaya_packs ADD COLUMN provider TEXT NOT NULL DEFAULT ''");
      }
      if (!cols.has('aligned_sentences')) {
        db.exec('ALTER TABLE inline_nissaya_packs ADD COLUMN aligned_sentences INTEGER NOT NULL DEFAULT 0');
      }
      if (!cols.has('total_sentences')) {
        db.exec('ALTER TABLE inline_nissaya_packs ADD COLUMN total_sentences INTEGER NOT NULL DEFAULT 0');
      }

      this._stmtGet = db.prepare(
        `SELECT source, model, provider, aligned_sentences, total_sentences, updated_at, data_z
         FROM inline_nissaya_packs
         WHERE book_code = ? AND chapter_index = ? AND lang = ?
         LIMIT 1`
      );
      this._stmtUpsert = db.prepare(
        `INSERT INTO inline_nissaya_packs (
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
           data_z = excluded.data_z`
      );
      this._stmtStatsByLang = db.prepare(
        `SELECT
           lang,
           COUNT(*) AS chapters,
           COUNT(DISTINCT book_code) AS books,
           COALESCE(SUM(aligned_sentences), 0) AS aligned_sentences,
           COALESCE(SUM(total_sentences), 0) AS total_sentences,
           MAX(updated_at) AS last_updated
         FROM inline_nissaya_packs
         WHERE source IN ('ai', 'prebuilt')
         GROUP BY lang
         ORDER BY chapters DESC, lang ASC`
      );
      this.db = db;
    } catch (err) {
      console.warn('[InlineNissayaEngine] Failed to initialize inline_nissaya.db:', err.message);
    }
  }

  _ensureDictDb() {
    if (this._dictChecked) return this.dictDb;
    this._dictChecked = true;
    const dictPath = this.resolveDbPath('dictionaries.db');
    if (!dictPath || !fs.existsSync(dictPath)) return null;
    try {
      const db = new Database(dictPath, { readonly: true });
      db.exec('PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY; PRAGMA query_only = 1; PRAGMA cache_size = -4000;');
      try {
        const row = db.prepare("SELECT value FROM dict_meta WHERE key = 'sources' LIMIT 1").get();
        if (row?.value) {
          const sources = String(row.value).split(',').map((s) => s.trim().toLowerCase());
          const dpdIdx = sources.indexOf('dpd');
          const splitIdx = sources.indexOf('splitter');
          if (dpdIdx !== -1) this._dpdSourceId = dpdIdx;
          if (splitIdx !== -1) this._splitterSourceId = splitIdx;
        }
      } catch (_) {}
      this._stmtDpdEntries = db.prepare('SELECT defi_z FROM dict_entries WHERE source_id = ? AND word = ? LIMIT ?');
      this._stmtDpdSyns = db.prepare('SELECT word FROM dict_synonyms WHERE synonym = ? LIMIT 6');
      this.dictDb = db;
    } catch (err) {
      console.warn('[InlineNissayaEngine] Failed to open dictionaries.db:', err.message);
    }
    return this.dictDb;
  }

  lookupDpdWord(rawWord, depth = 0) {
    const db = this._ensureDictDb();
    if (!db) return '';
    const w = normalizePaliWord(rawWord);
    if (!w || w.length < 2 || /^\d+$/.test(w)) return '';

    const cached = this._lruGet(this.dpdGlossCache, w);
    if (cached !== undefined) return cached;

    const glosses = [];
    const pushEntries = (word, limit) => {
      const rows = this._stmtDpdEntries.all(this._dpdSourceId, word, limit);
      for (const r of rows) {
        const g = extractDpdCompactGloss(r.defi_z);
        if (g && !glosses.includes(g)) glosses.push(g);
      }
    };

    // 1. Direct DPD lookup
    pushEntries(w, 2);

    // 2. Inflection/lemma lookup via dict_synonyms
    if (glosses.length < 2) {
      const syns = this._stmtDpdSyns.all(w);
      for (const s of syns) {
        if (!s?.word || s.word === w) continue;
        pushEntries(s.word, 2);
        if (glosses.length >= 3) break;
      }
    }

    // 3. Compound/sandhi splitter fallback
    if (glosses.length === 0 && depth === 0) {
      const srows = this._stmtDpdEntries.all(this._splitterSourceId, w, 1);
      if (srows.length > 0 && srows[0]?.defi_z) {
        const rawSplit = decodeZlibOrText(srows[0].defi_z);
        const firstOpt = rawSplit.split('@')[0].trim();
        const parts = firstOpt.split('+').map(normalizePaliWord).filter(Boolean);
        if (parts.length >= 2) {
          const partGlosses = [];
          for (const pt of parts.slice(0, 4)) {
            const pg = this.lookupDpdWord(pt, 1);
            if (pg) {
              let shortPg = pg.split('|')[0].trim();
              if (shortPg.length > 45) shortPg = shortPg.slice(0, 42).replace(/[ ;,]+$/, '') + '…';
              partGlosses.push(`${pt}: ${shortPg}`);
            }
          }
          glosses.push(
            partGlosses.length > 0
              ? `[${parts.join(' + ')}] ${partGlosses.join(' ; ')}`
              : `[${parts.join(' + ')}]`
          );
        }
      }
    }

    let result = glosses.slice(0, 3).join(' | ');
    if (result.length > 180) {
      result = result.slice(0, 177).replace(/[ ;,|]+$/, '') + '…';
    }
    this._lruSet(this.dpdGlossCache, w, result, MAX_DPD_GLOSS_CACHE);
    return result;
  }

  buildSentenceDpdGlossary(paliSent) {
    const glossary = {};
    if (!paliSent) return glossary;
    const tokens = String(paliSent).trim().split(/\s+/).filter(Boolean);
    for (const tok of tokens) {
      const w = normalizePaliWord(tok);
      if (!w || w.length < 2 || /^\d+$/.test(w) || Object.prototype.hasOwnProperty.call(glossary, w)) {
        continue;
      }
      const g = this.lookupDpdWord(w);
      if (g) glossary[w] = g;
    }
    return glossary;
  }

  _getTipitakaDb() {
    if (this.dbTipitaka) return this.dbTipitaka;
    const tpPath = this.resolveDbPath('tipitaka.db');
    if (tpPath && fs.existsSync(tpPath)) {
      this.dbTipitaka = new Database(tpPath, { readonly: true });
      this.dbTipitaka.exec('PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY; PRAGMA query_only = 1;');
    }
    return this.dbTipitaka;
  }

  _getPaliSentDb() {
    if (typeof this.getPaliSentDb === 'function') {
      const dbRef = this.getPaliSentDb();
      if (dbRef) return dbRef;
    }
    if (this.paliSentDb) return this.paliSentDb;
    const psPath = this.resolveDbPath('pali_sentences.db');
    if (psPath && fs.existsSync(psPath)) {
      this.paliSentDb = new Database(psPath, { readonly: true });
      this.paliSentDb.exec('PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY; PRAGMA query_only = 1;');
    }
    return this.paliSentDb;
  }

  _getTranslationEngine() {
    if (!this.translationEngine) {
      this.translationEngine = getTranslationEngine(this.dbDir);
    }
    return this.translationEngine;
  }

  _lruGet(map, key) {
    if (!map.has(key)) return undefined;
    const val = map.get(key);
    map.delete(key);
    map.set(key, val);
    return val;
  }

  _lruSet(map, key, val, maxSize) {
    if (map.has(key)) {
      map.delete(key);
    } else if (map.size >= maxSize) {
      const oldest = map.keys().next().value;
      map.delete(oldest);
    }
    map.set(key, val);
  }

  _loadChapterSentences(bookCode, chapterIndex, lang, { includeDpdGlossary = false } = {}) {
    const cleanCode = cleanBookCode(bookCode);
    const chapIdx = Number(chapterIndex);
    const transEng = this._getTranslationEngine();
    const resolvedLang = transEng.ensureLanguage(lang) || normalizeLangCode(lang);

    const tDb = this._getTipitakaDb();
    const psDb = this._getPaliSentDb();
    const paliMap = readChapterSentences(tDb, psDb, cleanCode, chapIdx);
    const transRes = transEng.getChapterTranslations(cleanCode, chapIdx, [resolvedLang], true);

    const transParas = transRes.translations?.[resolvedLang] || {};
    const transSents = transRes.sentences?.[resolvedLang] || {};

    const paraIndices = [...new Set([...Object.keys(transParas), ...Object.keys(transSents)])]
      .map((k) => Number(k))
      .filter((n) => Number.isFinite(n))
      .sort((a, b) => a - b);

    const paragraphs = {};
    let totalSentences = 0;

    for (const pi of paraIndices) {
      const pSentList = paliMap.get(pi) || [];
      const pByLine = new Map(pSentList.map((s) => [Number(s.lineId), s.text]));
      const tSentList = Array.isArray(transSents[pi]) ? transSents[pi] : [];

      const items = [];
      if (tSentList.length > 0) {
        for (const ts of tSentList) {
          const lineId = Number(ts.line_id ?? ts.line ?? 1);
          const transText = String(ts.translation ?? ts.text ?? '').trim();
          if (!transText) continue;
          const paliText = pByLine.get(lineId) || pSentList.map((s) => s.text).join(' ');
          items.push({
            line: lineId,
            pali: paliText,
            trans: transText,
            dpdGlossary: includeDpdGlossary ? this.buildSentenceDpdGlossary(paliText) : null,
          });
        }
      } else if (transParas[pi]) {
        const transText = String(transParas[pi]).trim();
        const paliText = pSentList.map((s) => s.text).join(' ');
        if (transText) {
          items.push({
            line: 1,
            pali: paliText,
            trans: transText,
            dpdGlossary: includeDpdGlossary ? this.buildSentenceDpdGlossary(paliText) : null,
          });
        }
      }

      if (items.length > 0) {
        paragraphs[String(pi)] = items;
        totalSentences += items.length;
      }
    }

    return { cleanCode, chapIdx, resolvedLang, paragraphs, totalSentences };
  }

  _buildMyNissayaPrebuiltPack(bookCode, chapterIndex) {
    const { paragraphs: rawParas, totalSentences } = this._loadChapterSentences(
      bookCode,
      chapterIndex,
      'my_nissaya'
    );

    const paragraphs = {};
    let totalCov = 0;
    let alignedSentences = 0;

    for (const [piStr, sentList] of Object.entries(rawParas)) {
      const alignedList = [];
      for (const item of sentList) {
        const pairs = parseMyNissayaPairs(item.trans);
        const metrics = computeAlignmentMetrics(item.pali, item.trans, pairs);
        totalCov += metrics.coverage;
        if (pairs.some((p) => p[1])) alignedSentences++;
        alignedList.push({
          line: item.line,
          pairs,
          source: 'prebuilt',
          coverage: metrics.coverage,
        });
      }
      paragraphs[piStr] = alignedList;
    }

    const avgCov = totalSentences > 0 ? Number((totalCov / totalSentences).toFixed(3)) : 0;
    return {
      source: 'prebuilt',
      aligned: alignedSentences > 0,
      model: '',
      provider: '',
      coverage: avgCov,
      alignedSentences,
      totalSentences,
      paragraphs,
    };
  }

  _readPackFromDb(bookCode, chapterIndex, lang) {
    if (!this._stmtGet) return null;
    try {
      const row = this._stmtGet.get(bookCode, chapterIndex, lang);
      if (!row || !row.data_z) return null;
      const source = row.source || 'ai';
      // Never serve legacy low-accuracy DPD heuristic rows
      if (source !== 'ai' && source !== 'prebuilt') return null;
      const parsed = JSON.parse(decodeZlibOrText(row.data_z));
      if (!parsed || typeof parsed !== 'object') return null;

      const paragraphs = parsed.paragraphs || {};
      let alignedSentences = Number(row.aligned_sentences || 0);
      let totalSentences = Number(row.total_sentences || 0);
      if (totalSentences === 0) {
        for (const list of Object.values(paragraphs)) {
          if (!Array.isArray(list)) continue;
          for (const item of list) {
            totalSentences++;
            if (item && (item.source === 'ai' || item.source === 'prebuilt')) {
              alignedSentences++;
            }
          }
        }
      }

      return {
        source,
        aligned: alignedSentences > 0,
        model: row.model || parsed.model || '',
        provider: row.provider || parsed.provider || '',
        coverage: parsed.coverage ?? 0,
        alignedSentences,
        totalSentences,
        updatedAt: row.updated_at || parsed.updatedAt || '',
        paragraphs,
      };
    } catch (_) {
      return null;
    }
  }

  savePackToDb(bookCode, chapterIndex, lang, pack) {
    const cleanCode = cleanBookCode(bookCode);
    const chapIdx = Number(chapterIndex);
    const resolvedLang = normalizeLangCode(lang);

    const paragraphs = pack.paragraphs || {};
    let alignedSentences = 0;
    let totalSentences = 0;
    for (const list of Object.values(paragraphs)) {
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        totalSentences++;
        if (item && (item.source === 'ai' || item.source === 'prebuilt')) {
          alignedSentences++;
        }
      }
    }

    const updatedAt = pack.updatedAt || new Date().toISOString();
    const payload = {
      source: pack.source || 'ai',
      aligned: alignedSentences > 0,
      model: pack.model || '',
      provider: pack.provider || '',
      coverage: pack.coverage ?? 0,
      alignedSentences: pack.alignedSentences ?? alignedSentences,
      totalSentences: pack.totalSentences ?? totalSentences,
      updatedAt,
      paragraphs,
    };

    if (payload.source === 'ai' || payload.source === 'prebuilt') {
      const lruKey = `${cleanCode}#${chapIdx}#${resolvedLang}`;
      this._lruSet(this.packCache, lruKey, payload, MAX_PACK_CACHE);
    }

    if (this._stmtUpsert) {
      const dataZ = zlib.deflateSync(Buffer.from(JSON.stringify(payload), 'utf8'), { level: 9 });
      this._stmtUpsert.run(
        cleanCode,
        chapIdx,
        resolvedLang,
        payload.source,
        payload.model,
        payload.provider,
        payload.alignedSentences,
        payload.totalSentences,
        updatedAt,
        dataZ
      );
    }
    return payload;
  }

  // Backward-compatible alias
  savePackToCacheDb(bookCode, chapterIndex, lang, pack) {
    return this.savePackToDb(bookCode, chapterIndex, lang, pack);
  }

  hasServerAiCredentials() {
    const creds = this._resolveLlmCredentials({});
    return Boolean(creds.apiKey);
  }

  getDbStats() {
    const serverCreds = this._resolveLlmCredentials({});
    let byLang = [];
    let totalChapters = 0;
    let totalAlignedSentences = 0;
    let dbSizeBytes = 0;

    if (this._stmtStatsByLang) {
      try {
        byLang = this._stmtStatsByLang.all();
        for (const row of byLang) {
          totalChapters += Number(row.chapters || 0);
          totalAlignedSentences += Number(row.aligned_sentences || 0);
        }
      } catch (_) {}
    }

    if (this.resolvedDbPath && fs.existsSync(this.resolvedDbPath)) {
      try {
        dbSizeBytes = fs.statSync(this.resolvedDbPath).size;
      } catch (_) {}
    }

    return {
      dbPath: this.resolvedDbPath,
      dbSizeBytes,
      serverAiConfigured: Boolean(serverCreds.apiKey),
      defaultProvider: serverCreds.provider || 'gemini',
      defaultModel: this._defaultModelForProvider(serverCreds.provider || 'gemini'),
      totalChapters,
      totalAlignedSentences,
      byLang,
    };
  }

  getChapterInlineNissaya(bookCode, chapterIndex, requestedLangs = ['en']) {
    const cleanCode = cleanBookCode(bookCode);
    const chapIdx = Number(chapterIndex);
    const langList = (Array.isArray(requestedLangs) ? requestedLangs : String(requestedLangs || '').split(','))
      .map((l) => l.trim())
      .filter(Boolean);
    const effectiveLangs = langList.length > 0 ? langList : ['en'];

    const langsOut = {};
    for (const rawLang of effectiveLangs) {
      const resolvedLang = this._getTranslationEngine().ensureLanguage(rawLang) || normalizeLangCode(rawLang);
      const lruKey = `${cleanCode}#${chapIdx}#${resolvedLang}`;

      let pack = this._lruGet(this.packCache, lruKey);
      if (!pack) {
        pack = this._readPackFromDb(cleanCode, chapIdx, resolvedLang);
        if (pack) {
          this._lruSet(this.packCache, lruKey, pack, MAX_PACK_CACHE);
        } else if (resolvedLang === 'my_nissaya') {
          pack = this._buildMyNissayaPrebuiltPack(cleanCode, chapIdx);
          if (pack.aligned) {
            this._lruSet(this.packCache, lruKey, pack, MAX_PACK_CACHE);
          }
        } else {
          // Not yet AI-aligned in inline_nissaya.db — do NOT synthesize inaccurate DPD guesses,
          // and do NOT cache this miss in RAM so external batch runs writing to inline_nissaya.db
          // become visible immediately without restarting server_api.
          const { totalSentences } = this._loadChapterSentences(cleanCode, chapIdx, resolvedLang);
          pack = {
            source: 'unaligned',
            aligned: false,
            model: '',
            provider: '',
            coverage: 0,
            alignedSentences: 0,
            totalSentences,
            paragraphs: {},
          };
        }
      }
      langsOut[resolvedLang] = pack;
    }

    return {
      book: cleanCode,
      chapter: chapIdx,
      serverAiConfigured: this.hasServerAiCredentials(),
      langs: langsOut,
    };
  }

  _defaultModelForProvider(provider) {
    if (provider === 'openrouter') return DEFAULT_OPENROUTER_MODEL;
    if (provider === 'openai') return DEFAULT_OPENAI_MODEL;
    return DEFAULT_GEMINI_MODEL;
  }

  _resolveLlmCredentials({ provider, apiKey }) {
    const explicitKey = String(apiKey || '').trim();
    const reqProv = String(provider || '').trim().toLowerCase();

    if (explicitKey) {
      return { provider: reqProv || 'gemini', apiKey: explicitKey };
    }

    const geminiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
    const openrouterKey = process.env.OPENROUTER_API_KEY || '';
    const openaiKey = process.env.OPENAI_API_KEY || '';

    if (reqProv === 'gemini' || reqProv === 'vertex') {
      return geminiKey ? { provider: reqProv, apiKey: geminiKey } : { provider: '', apiKey: '' };
    }
    if (reqProv === 'openrouter') {
      return openrouterKey ? { provider: 'openrouter', apiKey: openrouterKey } : { provider: '', apiKey: '' };
    }
    if (reqProv === 'openai') {
      return openaiKey ? { provider: 'openai', apiKey: openaiKey } : { provider: '', apiKey: '' };
    }

    if (geminiKey) return { provider: 'gemini', apiKey: geminiKey };
    if (openrouterKey) return { provider: 'openrouter', apiKey: openrouterKey };
    if (openaiKey) return { provider: 'openai', apiKey: openaiKey };
    return { provider: '', apiKey: '' };
  }

  async _callLlmBatch({ provider, apiKey, model, payload, systemPrompt = SYSTEM_PROMPT, maxRetries = 2 }) {
    const mName = model || this._defaultModelForProvider(provider);

    let lastErr = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        return await this._callLlmBatchOnce({ provider, apiKey, model: mName, payload, systemPrompt });
      } catch (err) {
        lastErr = err;
        if (attempt < maxRetries && isRetryableHttpError(err)) {
          await sleep(1000 * Math.pow(2, attempt));
          continue;
        }
        throw err;
      }
    }
    throw lastErr;
  }

  async _callLlmBatchOnce({ provider, apiKey, model, payload, systemPrompt }) {
    const gemma = isGemmaModel(model);
    if (provider === 'gemini' || provider === 'vertex') {
      const url =
        provider === 'vertex'
          ? `https://aiplatform.googleapis.com/v1beta1/publishers/google/models/${encodeURIComponent(model)}:generateContent`
          : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

      const reqBody = gemma
        ? {
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    text: `${systemPrompt}\n\nINPUT JSON:\n${JSON.stringify(payload)}\n\nOUTPUT ONLY VALID JSON:`,
                  },
                ],
              },
            ],
            generationConfig: {
              temperature: 0.1,
              maxOutputTokens: 8192,
            },
          }
        : {
            // Do NOT inject thinkingBudget: 0 (Gemini 3+ Flash-Lite rejects thinkingBudget: 0)
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: 'user', parts: [{ text: JSON.stringify(payload) }] }],
            generationConfig: {
              temperature: 0.1,
              maxOutputTokens: 8192,
              responseMimeType: 'application/json',
              responseSchema: GEMINI_RESPONSE_SCHEMA,
            },
          };

      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(reqBody),
      });
      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`HTTP ${res.status} from ${provider} (${model}): ${errText.slice(0, 300)}`);
      }
      const rawResp = await res.json();
      const parts = rawResp?.candidates?.[0]?.content?.parts || [];
      const candText =
        parts
          .filter((p) => p && !p.thought && p.text)
          .map((p) => p.text)
          .join('')
          .trim() || '{}';
      const parsed = parseJsonResponse(candText);
      const u = rawResp?.usageMetadata || {};
      return {
        items: Array.isArray(parsed?.items) ? parsed.items : [],
        model,
        usage: {
          promptTokens: Number(u.promptTokenCount || 0),
          completionTokens: Number(u.candidatesTokenCount || 0),
        },
      };
    }

    const baseUrl =
      provider === 'openrouter' ? 'https://openrouter.ai/api/v1' : 'https://api.openai.com/v1';
    const compatModel =
      provider === 'openrouter'
        ? model === DEFAULT_GEMINI_MODEL
          ? DEFAULT_OPENROUTER_MODEL
          : model
        : model === DEFAULT_GEMINI_MODEL
        ? DEFAULT_OPENAI_MODEL
        : model;

    const reqBody = {
      model: compatModel,
      temperature: 0.1,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: JSON.stringify(payload) },
      ],
    };
    if (!gemma) {
      reqBody.response_format = { type: 'json_object' };
    }

    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(reqBody),
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`HTTP ${res.status} from ${provider} (${compatModel}): ${errText.slice(0, 300)}`);
    }
    const rawResp = await res.json();
    const content = rawResp?.choices?.[0]?.message?.content || '{}';
    const parsed = parseJsonResponse(content);
    const u = rawResp?.usage || {};
    return {
      items: Array.isArray(parsed?.items) ? parsed.items : [],
      model: compatModel,
      usage: {
        promptTokens: Number(u.prompt_tokens || 0),
        completionTokens: Number(u.completion_tokens || 0),
      },
    };
  }

  async enhanceChapterInlineNissaya(bookCode, chapterIndex, options = {}) {
    const cleanCode = cleanBookCode(bookCode);
    const chapIdx = Number(chapterIndex);
    const transEng = this._getTranslationEngine();
    const resolvedLang = transEng.ensureLanguage(options.lang || 'en') || normalizeLangCode(options.lang || 'en');
    const pStartNum =
      options.paraStart !== null && options.paraStart !== undefined && options.paraStart !== ''
        ? Number(options.paraStart)
        : null;
    const pEndNum =
      options.paraEnd !== null && options.paraEnd !== undefined && options.paraEnd !== ''
        ? Number(options.paraEnd)
        : null;
    const force = Boolean(options.force);

    // Deduplicate concurrent identical requests so double-clicks don't double-bill AI APIs
    const jobKey = `${cleanCode}#${chapIdx}#${resolvedLang}#${pStartNum ?? ''}#${pEndNum ?? ''}#${force ? '1' : '0'}`;
    if (!options.llmCaller && this._pendingEnhanceJobs.has(jobKey)) {
      return this._pendingEnhanceJobs.get(jobKey);
    }

    let jobPromise;
    jobPromise = (async () => {
      try {
        return await this._runEnhanceChapterInlineNissaya(cleanCode, chapIdx, resolvedLang, {
          ...options,
          paraStart: pStartNum,
          paraEnd: pEndNum,
          force,
        });
      } finally {
        if (!options.llmCaller && this._pendingEnhanceJobs.get(jobKey) === jobPromise) {
          this._pendingEnhanceJobs.delete(jobKey);
        }
      }
    })();

    if (!options.llmCaller) {
      this._pendingEnhanceJobs.set(jobKey, jobPromise);
    }

    return jobPromise;
  }

  async _runEnhanceChapterInlineNissaya(cleanCode, chapIdx, resolvedLang, options = {}) {
    const {
      paraStart = null,
      paraEnd = null,
      provider: reqProvider = '',
      apiKey: reqApiKey = '',
      model = '',
      batchSize = 8,
      force = false,
      onlyMissing = !force,
      llmCaller = null,
    } = options;

    // Canonical my_nissaya already has exact pairs — persist and return without AI spend
    if (resolvedLang === 'my_nissaya') {
      const prebuilt = this._buildMyNissayaPrebuiltPack(cleanCode, chapIdx);
      const saved = this.savePackToDb(cleanCode, chapIdx, resolvedLang, prebuilt);
      return {
        book: cleanCode,
        chapter: chapIdx,
        lang: resolvedLang,
        source: 'prebuilt',
        aligned: saved.aligned,
        paragraphs: saved.paragraphs,
        stats: {
          totalSentences: saved.totalSentences,
          aiValidated: saved.alignedSentences,
          skippedCached: 0,
          repaired: 0,
          unalignedFallback: Math.max(0, saved.totalSentences - saved.alignedSentences),
          avgPaliGrounding: 100.0,
          coverage: saved.coverage,
          provider: 'prebuilt',
          model: 'my_nissaya',
          promptTokens: 0,
          completionTokens: 0,
        },
      };
    }

    const creds = this._resolveLlmCredentials({ provider: reqProvider, apiKey: reqApiKey });
    if (!creds.apiKey) {
      const err = new Error(
        'No AI API key provided or configured on server (GEMINI_API_KEY, OPENROUTER_API_KEY, or OPENAI_API_KEY).'
      );
      err.statusCode = 400;
      throw err;
    }

    const { paragraphs: rawParas } = this._loadChapterSentences(cleanCode, chapIdx, resolvedLang, {
      includeDpdGlossary: true,
    });

    // Load any previously saved AI paragraphs from inline_nissaya.db so we can merge/resume
    const existingDbPack = this._readPackFromDb(cleanCode, chapIdx, resolvedLang);
    const mergedParagraphs = {};
    if (existingDbPack && existingDbPack.paragraphs) {
      for (const [k, v] of Object.entries(existingDbPack.paragraphs)) {
        if (Array.isArray(v)) mergedParagraphs[k] = [...v];
      }
    }

    const existingAiById = new Map();
    for (const [piStr, list] of Object.entries(mergedParagraphs)) {
      for (const item of list) {
        if (item && item.source === 'ai' && Array.isArray(item.pairs) && item.pairs.length > 0) {
          existingAiById.set(`p${piStr}_l${item.line}`, item);
        }
      }
    }

    const targetSentences = [];
    const skippedCachedSentences = [];

    for (const [piStr, sentList] of Object.entries(rawParas)) {
      const pi = Number(piStr);
      if (paraStart !== null && Number.isFinite(paraStart) && pi < paraStart) continue;
      if (paraEnd !== null && Number.isFinite(paraEnd) && pi > paraEnd) continue;
      for (const s of sentList) {
        const id = `p${pi}_l${s.line}`;
        const existingAi = onlyMissing && !force ? existingAiById.get(id) : null;
        if (existingAi) {
          skippedCachedSentences.push({ id, paraKey: piStr, item: existingAi });
          continue;
        }
        targetSentences.push({
          id,
          paraIndex: pi,
          paraKey: piStr,
          line: s.line,
          pali: s.pali,
          trans: s.trans,
          dpdGlossary: s.dpdGlossary || null,
        });
      }
    }

    let usedModel = model || this._defaultModelForProvider(creds.provider);
    let promptTokens = 0;
    let completionTokens = 0;

    // Fast path: everything in requested range is already AI-aligned in inline_nissaya.db
    if (targetSentences.length === 0 && existingDbPack && existingDbPack.aligned) {
      return {
        book: cleanCode,
        chapter: chapIdx,
        lang: resolvedLang,
        source: existingDbPack.source || 'ai',
        aligned: true,
        paragraphs: existingDbPack.paragraphs,
        stats: {
          totalSentences: skippedCachedSentences.length,
          aiValidated: skippedCachedSentences.length,
          skippedCached: skippedCachedSentences.length,
          repaired: 0,
          unalignedFallback: 0,
          avgPaliGrounding: 100.0,
          coverage: existingDbPack.coverage,
          provider: existingDbPack.provider || creds.provider,
          model: existingDbPack.model || usedModel,
          promptTokens: 0,
          completionTokens: 0,
        },
      };
    }

    const callBatchFn = llmCaller || ((args) => this._callLlmBatch(args));
    const effBatchSize = Math.max(1, Math.min(15, Number(batchSize) || 8));

    const llmById = new Map();
    for (let i = 0; i < targetSentences.length; i += effBatchSize) {
      const batch = targetSentences.slice(i, i + effBatchSize);
      const payload = batch.map((s) => {
        const item = { id: s.id, pali: s.pali, trans: s.trans };
        if (s.dpdGlossary && Object.keys(s.dpdGlossary).length > 0) {
          item.dpd_glossary = s.dpdGlossary;
        }
        return item;
      });
      const resp = await callBatchFn({
        provider: creds.provider,
        apiKey: creds.apiKey,
        model: usedModel,
        payload,
        systemPrompt: SYSTEM_PROMPT,
      });
      if (resp.model) usedModel = resp.model;
      promptTokens += resp.usage?.promptTokens || 0;
      completionTokens += resp.usage?.completionTokens || 0;
      for (const item of resp.items || []) {
        if (item && item.id && Array.isArray(item.pairs)) {
          llmById.set(String(item.id), item.pairs);
        }
      }
    }

    // Validate pass 1 (verbatim target + >=65% Pali grounding + anti-zipping checks)
    const validatedById = new Map();
    const failedForRepair = [];

    for (const s of targetSentences) {
      const sanitized = sanitizePairs(llmById.get(s.id));
      if (sanitized.length > 0) {
        const m = computeAlignmentMetrics(s.pali, s.trans, sanitized);
        if (m.passed) {
          validatedById.set(s.id, { pairs: sanitized, metrics: m, repaired: false });
          continue;
        }
        failedForRepair.push({ sentence: s, previousPairs: sanitized, reason: m.errorReason });
      } else {
        failedForRepair.push({
          sentence: s,
          previousPairs: [],
          reason: 'No pairs returned for this sentence ID.',
        });
      }
    }

    // Automatic 1-pass repair retry for any failed sentences
    let repairedCount = 0;
    if (failedForRepair.length > 0) {
      const repairMap = new Map();
      for (let i = 0; i < failedForRepair.length; i += effBatchSize) {
        const batch = failedForRepair.slice(i, i + effBatchSize);
        const repairPayload = batch.map(({ sentence: s, previousPairs, reason }) => {
          const item = {
            id: s.id,
            pali: s.pali,
            trans: s.trans,
            previous_error: reason,
            previous_pairs: previousPairs,
          };
          if (s.dpdGlossary && Object.keys(s.dpdGlossary).length > 0) {
            item.dpd_glossary = s.dpdGlossary;
          }
          return item;
        });
        try {
          const resp = await callBatchFn({
            provider: creds.provider,
            apiKey: creds.apiKey,
            model: usedModel,
            payload: repairPayload,
            systemPrompt: REPAIR_SYSTEM_PROMPT,
          });
          if (resp.model) usedModel = resp.model;
          promptTokens += resp.usage?.promptTokens || 0;
          completionTokens += resp.usage?.completionTokens || 0;
          for (const item of resp.items || []) {
            if (item && item.id && Array.isArray(item.pairs)) {
              repairMap.set(String(item.id), item.pairs);
            }
          }
        } catch (_) {
          // Non-fatal: unfixed sentences stay cleanly unaligned
        }
      }

      for (const { sentence: s } of failedForRepair) {
        const sanitized = sanitizePairs(repairMap.get(s.id));
        if (sanitized.length > 0) {
          const m = computeAlignmentMetrics(s.pali, s.trans, sanitized);
          if (m.passed) {
            validatedById.set(s.id, { pairs: sanitized, metrics: m, repaired: true });
            repairedCount++;
          }
        }
      }
    }

    let aiValidated = 0;
    let unalignedFallback = 0;
    let groundingSum = 0;

    // Rebuild affected paragraphs cleanly in line order
    const affectedParaKeys = new Set(targetSentences.map((s) => s.paraKey));
    for (const paraKey of affectedParaKeys) {
      const fullSentList = rawParas[paraKey] || [];
      const existingByLine = new Map((mergedParagraphs[paraKey] || []).map((x) => [Number(x.line), x]));
      const rebuilt = [];

      for (const s of fullSentList) {
        const id = `p${paraKey}_l${s.line}`;
        const validated = validatedById.get(id);
        if (validated) {
          aiValidated++;
          groundingSum += validated.metrics.paliGroundedPct;
          rebuilt.push({
            line: s.line,
            pairs: validated.pairs,
            source: 'ai',
            coverage: validated.metrics.coverage,
          });
          continue;
        }

        const prev = existingByLine.get(Number(s.line));
        if (prev && prev.source === 'ai') {
          rebuilt.push(prev);
          continue;
        }

        // Did we target this sentence and fail validation even after repair?
        if (targetSentences.some((ts) => ts.id === id)) {
          unalignedFallback++;
        }
        rebuilt.push({
          line: s.line,
          pairs: [[s.trans, '']],
          source: 'unaligned',
          coverage: 0,
        });
      }

      mergedParagraphs[paraKey] = rebuilt;
    }

    let covSum = 0;
    let covCount = 0;
    let alignedSentences = 0;
    let totalSentences = 0;
    for (const list of Object.values(mergedParagraphs)) {
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        totalSentences++;
        covSum += item.coverage || 0;
        covCount++;
        if (item.source === 'ai' || item.source === 'prebuilt') {
          alignedSentences++;
        }
      }
    }

    const chapterCoverage = covCount > 0 ? Number((covSum / covCount).toFixed(3)) : 0;
    const packSource = alignedSentences > 0 ? 'ai' : 'unaligned';

    let savedPack;
    if (alignedSentences > 0) {
      savedPack = this.savePackToDb(cleanCode, chapIdx, resolvedLang, {
        source: packSource,
        model: usedModel,
        provider: creds.provider,
        coverage: chapterCoverage,
        alignedSentences,
        totalSentences,
        paragraphs: mergedParagraphs,
      });
    } else {
      savedPack = {
        source: 'unaligned',
        aligned: false,
        model: usedModel,
        provider: creds.provider,
        coverage: 0,
        alignedSentences: 0,
        totalSentences,
        paragraphs: mergedParagraphs,
      };
    }

    const nTargeted = targetSentences.length;
    return {
      book: cleanCode,
      chapter: chapIdx,
      lang: resolvedLang,
      source: savedPack.source,
      aligned: savedPack.aligned,
      paragraphs: savedPack.paragraphs,
      stats: {
        totalSentences: nTargeted + skippedCachedSentences.length,
        aiValidated: aiValidated + skippedCachedSentences.length,
        newlyAligned: aiValidated,
        skippedCached: skippedCachedSentences.length,
        repaired: repairedCount,
        unalignedFallback,
        avgPaliGrounding: aiValidated > 0 ? Number((groundingSum / aiValidated).toFixed(1)) : 0,
        coverage: chapterCoverage,
        provider: creds.provider,
        model: usedModel,
        promptTokens,
        completionTokens,
      },
    };
  }

  close() {
    for (const ref of [this.db, this.dictDb]) {
      try {
        if (ref && typeof ref.close === 'function') ref.close();
      } catch (_) {}
    }
    this.db = null;
    this.dictDb = null;
    this._dictChecked = false;
  }
}

module.exports = {
  InlineNissayaEngine,
  parseMyNissayaPairs,
  computeAlignmentMetrics,
  decodeZlibOrText,
  stripDiacritics,
  tokenizePaliSentence,
  MAX_PACK_CACHE,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_OPENROUTER_MODEL,
  DEFAULT_OPENAI_MODEL,
  SYSTEM_PROMPT,
  REPAIR_SYSTEM_PROMPT,
};
