'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const Database = require('better-sqlite3');
const { readChapterPack, readChapterTranslationPack, hasChapterTransPack } = require('./tipitakaCoreHelper');

const BIT_VINAYA = 1 << 0;
const BIT_SUTTA = 1 << 1;
const BIT_ABHIDHAMMA = 1 << 2;
const BIT_PITAKA_ANNA = 1 << 3;

const BIT_MULA = 1 << 4;
const BIT_ATTHA = 1 << 5;
const BIT_TIKA = 1 << 6;
const BIT_LAYER_ANNA = 1 << 7;

const BIT_DN = 1 << 8;
const BIT_MN = 1 << 9;
const BIT_SN = 1 << 10;
const BIT_AN = 1 << 11;
const BIT_KN = 1 << 12;
const BIT_DHP = 1 << 13;
const BIT_JA = 1 << 14;

const MAX_QUERY_CACHE = 256;
const MAX_NISSAYA_CACHE = 64;

const LEXICAL_STOP_WORDS = new Set([
  'about', 'after', 'also', 'been', 'before', 'being', 'between', 'both', 'could',
  'does', 'doing', 'during', 'each', 'from', 'have', 'having', 'here', 'into',
  'just', 'like', 'many', 'more', 'most', 'much', 'must', 'neither', 'only',
  'other', 'over', 'same', 'should', 'some', 'such', 'than', 'that', 'their',
  'them', 'then', 'there', 'these', 'they', 'this', 'those', 'through', 'tight',
  'under', 'until', 'very', 'what', 'when', 'where', 'which', 'while', 'with',
  'would', 'story', 'sutta', 'discourse', 'buddha', 'monk', 'monks', 'teaching',
  'explain', 'find', 'tell', 'give', 'show', 'what', 'loose', 'handing',
]);

function foldDiacritics(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function extractDistinctiveTerms(query) {
  const folded = foldDiacritics(query);
  const raw = folded.split(/[^a-z0-9]+/).filter((t) => t.length >= 4 && !LEXICAL_STOP_WORDS.has(t));
  return Array.from(new Set(raw)).slice(0, 12);
}

let _getDbTipitaka = null;
let _resolveDbPath = null;
let _getTranslationDb = null;

let _semanticDb = null;
let _nissayaDb = null;
let _nissayaChecked = false;
let _indexLoaded = false;
let _indexFailed = false;
let _dim = 384;
let _chunkCount = 0;
let _filterTags = null; // Uint16Array(N)
let _vectors = null;    // Int8Array(N * dim)
let _stmtChunkById = null;
let _bookMetaCache = null;

let _embedderPromise = null;
const _queryVecCache = new Map();
const _nissayaPackCache = new Map();

function initSemanticSearchEngine({ getDbTipitaka, resolveDbPath, getTranslationDb } = {}) {
  _getDbTipitaka = getDbTipitaka || null;
  _resolveDbPath = resolveDbPath || null;
  _getTranslationDb = getTranslationDb || null;
}

function resolveFile(filename) {
  if (_resolveDbPath) {
    const p = _resolveDbPath(filename);
    if (p && fs.existsSync(p)) return p;
  }
  const local = path.resolve(__dirname, 'db', filename);
  if (fs.existsSync(local)) return local;
  return null;
}

function ensureIndexLoaded() {
  if (_indexLoaded) return true;
  if (_indexFailed) return false;

  const dbPath = resolveFile('semantic_tipitaka.db');
  if (!dbPath) {
    _indexFailed = true;
    return false;
  }

  try {
    const db = new Database(dbPath, { readonly: true });
    db.exec('PRAGMA query_only = 1;');

    const metaRows = db.prepare('SELECT key, value FROM semantic_meta').all();
    const meta = Object.fromEntries(metaRows.map((r) => [r.key, r.value]));
    const dim = Number(meta.dim || 384);
    const n = Number(meta.chunk_count || 0);
    if (!n || !dim) {
      db.close();
      _indexFailed = true;
      return false;
    }

    const tagRow = db.prepare("SELECT data FROM meta_blobs WHERE key = 'filter_tags_u16le'").get();
    if (!tagRow || !tagRow.data) {
      db.close();
      _indexFailed = true;
      return false;
    }
    const tagBuf = Buffer.from(tagRow.data);
    const filterTags = new Uint16Array(tagBuf.buffer, tagBuf.byteOffset, Math.floor(tagBuf.byteLength / 2));

    const vectors = new Int8Array(n * dim);
    const blocks = db.prepare('SELECT start_id, count, data FROM vector_blocks ORDER BY block_index').all();
    for (const blk of blocks) {
      const b = Buffer.from(blk.data);
      const src = new Int8Array(b.buffer, b.byteOffset, blk.count * dim);
      vectors.set(src, blk.start_id * dim);
    }

    _semanticDb = db;
    _dim = dim;
    _chunkCount = n;
    _filterTags = filterTags;
    _vectors = vectors;
    _stmtChunkById = db.prepare(
      'SELECT chunk_id, book_code, chapter_index, para_start, para_end, para_num, pitaka, layer, nikaya, title FROM chunks WHERE chunk_id = ?'
    );
    _indexLoaded = true;
    return true;
  } catch (err) {
    console.warn('[SemanticSearch] Failed to load semantic_tipitaka.db:', err.message);
    _indexFailed = true;
    return false;
  }
}

function getNissayaDb() {
  if (_nissayaDb) return _nissayaDb;
  if (_nissayaChecked) return null;
  _nissayaChecked = true;
  const p = resolveFile('inline_nissaya.db');
  if (!p) return null;
  try {
    const db = new Database(p, { readonly: true });
    db.exec('PRAGMA query_only = 1;');
    _nissayaDb = db;
    return _nissayaDb;
  } catch (_) {
    return null;
  }
}

function getInlineNissayaSnippet({ bookCode, chapterIndex, paraStart, paraEnd = paraStart, lang = 'en', maxChars = 600 } = {}) {
  const ndb = getNissayaDb();
  if (!ndb || !bookCode) return null;

  const cleanLang = String(lang || 'en').toLowerCase();
  const cacheKey = `${bookCode}#${chapterIndex}#${cleanLang}`;
  let pack = _nissayaPackCache.get(cacheKey);
  if (pack === undefined) {
    pack = null;
    try {
      const row = ndb
        .prepare('SELECT data_z FROM inline_nissaya_packs WHERE book_code = ? AND chapter_index = ? AND lang = ? LIMIT 1')
        .get(bookCode, Number(chapterIndex), cleanLang);
      if (row && row.data_z) {
        const raw = Buffer.isBuffer(row.data_z) ? zlib.inflateSync(row.data_z).toString('utf8') : String(row.data_z);
        pack = JSON.parse(raw);
      }
    } catch (_) {
      pack = null;
    }
    if (_nissayaPackCache.size >= MAX_NISSAYA_CACHE) {
      _nissayaPackCache.delete(_nissayaPackCache.keys().next().value);
    }
    _nissayaPackCache.set(cacheKey, pack);
  }

  if (!pack || !pack.paragraphs) return null;
  const pStart = Number(paraStart);
  const pEnd = Number(paraEnd ?? paraStart);
  const parts = [];
  let totalLen = 0;

  for (let p = pStart; p <= pEnd && totalLen < maxChars; p++) {
    const sents = pack.paragraphs[String(p)];
    if (!Array.isArray(sents)) continue;
    for (const s of sents) {
      if (!s || s.source !== 'ai' || !Array.isArray(s.pairs)) continue;
      for (const pair of s.pairs) {
        if (!Array.isArray(pair) || pair.length < 2) continue;
        const tr = String(pair[0] || '').trim();
        const pa = String(pair[1] || '').trim();
        if (!tr) continue;
        const seg = pa ? `${tr} (${pa})` : tr;
        parts.push(seg);
        totalLen += seg.length + 3;
        if (totalLen >= maxChars) break;
      }
      if (totalLen >= maxChars) break;
    }
  }

  if (parts.length === 0) return null;
  const joined = parts.join(' · ');
  return joined.length > maxChars ? `${joined.slice(0, maxChars - 1)}…` : joined;
}

async function getEmbedder() {
  if (!_embedderPromise) {
    _embedderPromise = (async () => {
      const { pipeline, env } = await import('@huggingface/transformers');
      env.cacheDir = process.env.SEMANTIC_MODEL_CACHE_DIR || path.resolve(__dirname, '.hf_cache');
      env.allowLocalModels = true;
      return pipeline('feature-extraction', 'Xenova/multilingual-e5-small', {
        dtype: 'q8',
      });
    })().catch((err) => {
      _embedderPromise = null;
      throw err;
    });
  }
  return _embedderPromise;
}

async function embedQueryInt8(query) {
  const clean = String(query || '').trim();
  if (!clean) return null;
  const cached = _queryVecCache.get(clean);
  if (cached) {
    _queryVecCache.delete(clean);
    _queryVecCache.set(clean, cached);
    return cached;
  }

  const extractor = await getEmbedder();
  const output = await extractor(`query: ${clean}`, { pooling: 'mean', normalize: true });
  const floats = output.data;
  const q = new Int8Array(_dim);
  for (let i = 0; i < _dim; i++) {
    const v = Math.round((floats[i] || 0) * 127);
    q[i] = v > 127 ? 127 : v < -127 ? -127 : v;
  }

  if (_queryVecCache.size >= MAX_QUERY_CACHE) {
    _queryVecCache.delete(_queryVecCache.keys().next().value);
  }
  _queryVecCache.set(clean, q);
  return q;
}

function buildFilterMasks({ categories = [], nikayas = [], pitaka = '', layer = '' } = {}) {
  const cats = [
    ...(Array.isArray(categories) ? categories : categories ? [categories] : []),
    ...(pitaka ? [pitaka] : []),
    ...(layer ? [layer] : []),
  ]
    .map((x) => String(x || '').toLowerCase().trim())
    .filter(Boolean);

  const niks = (Array.isArray(nikayas) ? nikayas : nikayas ? [nikayas] : [])
    .map((x) => String(x || '').toLowerCase().trim())
    .filter(Boolean);

  let collectionMask = 0;
  let layerMask = 0;

  for (const c of cats) {
    if (c === 'vinaya') collectionMask |= BIT_VINAYA;
    else if (c === 'sutta') collectionMask |= BIT_SUTTA;
    else if (c === 'abhidhamma') collectionMask |= BIT_ABHIDHAMMA;
    else if (c === 'mula' || c === 'mūla') layerMask |= BIT_MULA;
    else if (c === 'attha' || c === 'atthakatha' || c === 'aṭṭhakathā' || c === 'commentary') layerMask |= BIT_ATTHA;
    else if (c === 'tika' || c === 'ṭīkā' || c === 'subcommentary') layerMask |= BIT_TIKA;
    else if (c === 'anna' || c === 'añña') layerMask |= BIT_LAYER_ANNA;
  }

  for (const n of niks) {
    if (n === 'dn') collectionMask |= BIT_DN;
    else if (n === 'mn') collectionMask |= BIT_MN;
    else if (n === 'sn') collectionMask |= BIT_SN;
    else if (n === 'an') collectionMask |= BIT_AN;
    else if (n === 'kn') collectionMask |= BIT_KN;
    else if (n === 'dhp') collectionMask |= BIT_DHP;
    else if (n === 'ja' || n === 'jataka') collectionMask |= BIT_JA;
  }

  return { collectionMask, layerMask };
}

function getBookMeta(bookCode) {
  if (!_bookMetaCache) {
    _bookMetaCache = new Map();
    const db = _getDbTipitaka ? _getDbTipitaka() : null;
    if (db) {
      try {
        for (const r of db.prepare('SELECT code, title, category FROM books').all()) {
          _bookMetaCache.set(r.code, { title: r.title, category: r.category });
        }
      } catch (_) {}
    }
  }
  return _bookMetaCache.get(bookCode) || { title: bookCode, category: '' };
}

function readHydratedPassageText(bookCode, chapterIndex, paraStart, paraEnd, langs) {
  const db = _getDbTipitaka ? _getDbTipitaka() : null;
  const paliParts = [];
  if (db) {
    const pack = readChapterPack(db, bookCode, chapterIndex);
    const maxPara = Math.min(paraEnd, paraStart + 2);
    for (let p = paraStart; p <= maxPara; p++) {
      const pt = pack.paliMap.get(p);
      if (pt) paliParts.push(pt);
    }
  }
  const pali = paliParts.join(' ').slice(0, 900);

  const translations = {};
  const targetLangs = Array.from(new Set(['en', ...(Array.isArray(langs) ? langs : [])])).filter(Boolean);
  for (const lang of targetLangs.slice(0, 3)) {
    const tdb = _getTranslationDb ? _getTranslationDb(lang) : null;
    if (!tdb || !hasChapterTransPack(tdb)) continue;
    const tpack = readChapterTranslationPack(tdb, bookCode, chapterIndex);
    const trParts = [];
    const maxPara = Math.min(paraEnd, paraStart + 2);
    for (let p = paraStart; p <= maxPara; p++) {
      const entry = tpack.get(p);
      if (entry?.translation) trParts.push(entry.translation);
    }
    if (trParts.length > 0) {
      translations[lang] = trParts.join(' ').slice(0, 900);
    }
  }

  return { pali, translations };
}

async function semanticSearch({
  query,
  categories = [],
  nikayas = [],
  pitaka = '',
  layer = '',
  langs = ['en'],
  limit = 10,
} = {}) {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery) {
    return { success: false, error: 'Missing query', results: [] };
  }
  if (!ensureIndexLoaded()) {
    return { success: false, error: 'Semantic index not available on this server', results: [] };
  }

  const qVec = await embedQueryInt8(cleanQuery);
  if (!qVec) {
    return { success: false, error: 'Failed to embed query', results: [] };
  }

  const { collectionMask, layerMask } = buildFilterMasks({ categories, nikayas, pitaka, layer });
  const kLimit = Math.max(1, Math.min(25, Number(limit) || 10));
  const terms = extractDistinctiveTerms(cleanQuery);
  const candLimit = Math.min(80, Math.max(terms.length > 0 ? 48 : 24, kLimit * 4));

  const N = _chunkCount;
  const D = _dim;
  const vecs = _vectors;
  const tags = _filterTags;
  const invScale = 1.0 / (127.0 * 127.0);
  const applyLayerTiebreak = layerMask === 0;

  const scoreVectorAt = (i) => {
    const base = i * D;
    let dot = 0;
    for (let j = 0; j < D; j += 8) {
      dot +=
        vecs[base + j] * qVec[j] +
        vecs[base + j + 1] * qVec[j + 1] +
        vecs[base + j + 2] * qVec[j + 2] +
        vecs[base + j + 3] * qVec[j + 3] +
        vecs[base + j + 4] * qVec[j + 4] +
        vecs[base + j + 5] * qVec[j + 5] +
        vecs[base + j + 6] * qVec[j + 6] +
        vecs[base + j + 7] * qVec[j + 7];
    }
    let score = dot * invScale;
    if (applyLayerTiebreak) {
      if (tags[i] & BIT_MULA) score += 0.008;
      else if (tags[i] & BIT_ATTHA) score += 0.004;
    }
    return score;
  };

  const topIds = new Int32Array(candLimit);
  const topScores = new Float64Array(candLimit);
  topIds.fill(-1);
  topScores.fill(-1e9);
  let minIdx = 0;
  let minScore = -1e9;

  for (let i = 0; i < N; i++) {
    const tag = tags[i];
    if (collectionMask !== 0 && (tag & collectionMask) === 0) continue;
    if (layerMask !== 0 && (tag & layerMask) === 0) continue;

    const score = scoreVectorAt(i);

    if (score > minScore) {
      topIds[minIdx] = i;
      topScores[minIdx] = score;
      let nextMinIdx = 0;
      let nextMinScore = topScores[0];
      for (let k = 1; k < candLimit; k++) {
        if (topScores[k] < nextMinScore) {
          nextMinScore = topScores[k];
          nextMinIdx = k;
        }
      }
      minIdx = nextMinIdx;
      minScore = nextMinScore;
    }
  }

  const candMap = new Map();
  for (let k = 0; k < candLimit; k++) {
    if (topIds[k] >= 0) {
      candMap.set(topIds[k], topScores[k]);
    }
  }

  // Inject title-matched chunks for distinctive proper nouns / Pāḷi titles (e.g. kukkutamitta)
  const titleTokens = terms.filter((t) => t.length >= 6).slice(0, 3);
  if (titleTokens.length > 0 && _semanticDb) {
    try {
      const stmtTitle = _semanticDb.prepare('SELECT chunk_id FROM chunks WHERE LOWER(title) LIKE ? LIMIT 12');
      for (const tok of titleTokens) {
        for (const r of stmtTitle.all(`%${tok}%`)) {
          const cid = r.chunk_id;
          const tag = tags[cid];
          if (collectionMask !== 0 && (tag & collectionMask) === 0) continue;
          if (layerMask !== 0 && (tag & layerMask) === 0) continue;
          if (!candMap.has(cid)) {
            candMap.set(cid, scoreVectorAt(cid));
          }
        }
      }
    } catch (_) {}
  }

  const ranked = Array.from(candMap.entries())
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 40);

  const hydrated = [];
  const seen = new Set();
  for (const cand of ranked) {
    const row = _stmtChunkById.get(cand.id);
    if (!row) continue;
    const dedupKey = `${row.book_code}:${row.chapter_index}:${row.para_start}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    const bMeta = getBookMeta(row.book_code);
    const { pali, translations } = readHydratedPassageText(
      row.book_code,
      row.chapter_index,
      row.para_start,
      row.para_end,
      langs
    );

    let finalScore = cand.score;
    if (terms.length > 0) {
      const foldedTitle = foldDiacritics(row.title || '');
      const foldedBody = foldDiacritics(`${pali} ${translations.en || ''}`);
      let titleHits = 0;
      let bodyHits = 0;
      for (const t of terms) {
        if (foldedTitle.includes(t)) titleHits++;
        if (foldedBody.includes(t)) bodyHits++;
      }
      finalScore += Math.min(0.10, titleHits * 0.04);
      finalScore += Math.min(0.06, bodyHits * 0.015);
      if (bodyHits >= Math.max(2, Math.ceil(terms.length * 0.5))) {
        finalScore += 0.03;
      }
    }

    const nissaya = getInlineNissayaSnippet({
      bookCode: row.book_code,
      chapterIndex: row.chapter_index,
      paraStart: row.para_start,
      paraEnd: row.para_end,
      lang: 'en',
      maxChars: 550,
    });

    const citationRef = `[${row.book_code}:c${row.chapter_index}:p${row.para_start}]`;
    hydrated.push({
      book_code: row.book_code,
      book_title: bMeta.title,
      category: bMeta.category,
      pitaka: row.pitaka,
      layer: row.layer,
      nikaya: row.nikaya,
      chapter_index: row.chapter_index,
      chapter_title: row.title || '',
      sutta_title: row.title || '',
      para_index: row.para_start,
      para_end: row.para_end,
      para_num: row.para_num || String(row.para_start),
      score: Number(finalScore.toFixed(4)),
      citation_ref: citationRef,
      url: `/book/${row.book_code}/${row.chapter_index}#para${row.para_start}`,
      pali,
      translations,
      ...(nissaya ? { inline_nissaya: nissaya } : {}),
      _isFull: true,
    });
  }

  hydrated.sort((a, b) => b.score - a.score);
  const results = hydrated.slice(0, kLimit);

  return {
    success: true,
    query: cleanQuery,
    count: results.length,
    results,
  };
}

module.exports = {
  initSemanticSearchEngine,
  ensureIndexLoaded,
  semanticSearch,
  getInlineNissayaSnippet,
};
