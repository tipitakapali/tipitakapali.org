import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';

const ROOT = process.cwd();
const DB_DIR = path.join(ROOT, 'server_api', 'db');
const require = createRequire(path.join(ROOT, 'server_api', 'package.json'));
const Database = require('better-sqlite3');

const { initSemanticSearchEngine, semanticSearch } = require(path.join(ROOT, 'server_api', 'semanticSearchEngine.js'));

const dbTipitaka = new Database(path.join(DB_DIR, 'tipitaka.db'), { readonly: true });
const transDbs = new Map();
function getTranslationDb(lang) {
  const clean = String(lang || '').toLowerCase();
  if (transDbs.has(clean)) return transDbs.get(clean);
  try {
    const tdb = new Database(path.join(DB_DIR, `translation_${clean}.db`), { readonly: true });
    transDbs.set(clean, tdb);
    return tdb;
  } catch {
    return null;
  }
}

initSemanticSearchEngine({
  getDbTipitaka: () => dbTipitaka,
  resolveDbPath: (f) => path.join(DB_DIR, f),
  getTranslationDb,
});

test('semantic_tipitaka.db covers all 217 books', () => {
  const sdb = new Database(path.join(DB_DIR, 'semantic_tipitaka.db'), { readonly: true });
  try {
    const meta = Object.fromEntries(sdb.prepare('SELECT key, value FROM semantic_meta').all().map((r) => [r.key, r.value]));
    assert.equal(Number(meta.book_count), 217);
    assert.ok(Number(meta.chunk_count) > 100000, `Expected >100k chunks, got ${meta.chunk_count}`);
    assert.equal(Number(meta.dim), 384);
  } finally {
    sdb.close();
  }
});

test('semanticSearch retrieves Soṇa lute simile, MN 22 raft parable, and cross-lingual Vietnamese query', async () => {
  const lute = await semanticSearch({
    query: 'simile of tuning a lute string neither too tight nor too loose',
    limit: 8,
  });
  assert.equal(lute.success, true);
  assert.ok(lute.results.length > 0);
  const hasSona = lute.results.some((r) => r.book_code.startsWith('s0402') || r.book_code.startsWith('vin02'));
  assert.ok(hasSona, `Expected AN 6 / Vinaya Mahavagga in results: ${lute.results.map((r) => r.book_code).join(', ')}`);

  const raftEn = await semanticSearch({
    query: 'parable of the raft for crossing over, not for holding onto',
    limit: 8,
  });
  assert.equal(raftEn.success, true);
  assert.ok(raftEn.results.some((r) => r.book_code.startsWith('s0201')), `Expected MN 1-50 (s0201*) in results: ${raftEn.results.map((r) => r.book_code).join(', ')}`);

  const t0 = performance.now();
  const raftVi = await semanticSearch({
    query: 'ví dụ chiếc bè dùng để qua sông không phải để vác trên vai',
    langs: ['en', 'vi'],
    limit: 8,
  });
  const elapsedMs = performance.now() - t0;
  assert.equal(raftVi.success, true);
  assert.ok(raftVi.results.some((r) => r.book_code.startsWith('s0201')), `Expected MN 22 (s0201*) for Vietnamese query: ${raftVi.results.map((r) => r.book_code).join(', ')}`);
  assert.ok(elapsedMs < 500, `Expected <500ms warm query, got ${elapsedMs.toFixed(1)}ms`);
});

test('semanticSearch respects categories=[vinaya, mula] filter and hydrates inline_nissaya', async () => {
  const res = await semanticSearch({
    query: 'monk defeated by sexual intercourse parajika',
    categories: ['vinaya', 'mula'],
    limit: 6,
  });
  assert.equal(res.success, true);
  assert.ok(res.results.length > 0);
  for (const r of res.results) {
    assert.ok(r.book_code.startsWith('vin') && r.book_code.endsWith('.mul'), `Unexpected book_code: ${r.book_code}`);
    assert.match(r.citation_ref, /^\[vin\d+m\d*\.mul:c\d+:p\d+\]$/);
  }
});

test('hybrid semanticSearch ranks Kukkuṭamittanesādavatthu (s0502a.att) for Kukkuṭamitta story query', async () => {
  const res = await semanticSearch({
    query: 'Kukkuṭamitta hunter stream-enterer wife handing bow and arrows Dhammapada 124',
    langs: ['en', 'vi'],
    limit: 8,
  });
  assert.equal(res.success, true);
  assert.ok(
    res.results.some((r) => r.book_code === 's0502a.att' && r.para_index >= 2139 && r.para_index <= 2155),
    `Expected s0502a.att Kukkuṭamittanesādavatthu in top 8, got: ${res.results.map((r) => `${r.book_code}:p${r.para_index}`).join(', ')}`
  );
});

test('heuristicQueryUnderstanding does not emit Vietnamese stopwords or chopped stems as Pāḷi/English terms', () => {
  const { heuristicQueryUnderstanding } = require(path.join(ROOT, 'server_api', 'aiQueryUnderstanding.js'));
  const und = heuristicQueryUnderstanding('Tìm cho tôi câu chuyện vị nữ cư sĩ (đã đắt thánh) đưa cung tên cho gã săn bắn');
  assert.equal(und.detected_language, 'vi');
  assert.ok(!und.canonical_pali_terms.includes('Tìm'));
  assert.ok(!und.canonical_pali_terms.includes('cho'));
  assert.ok(!und.canonical_pali_terms.includes('tôi'));
  assert.ok(!und.english_keywords.includes('chuy'));
  assert.ok(!und.english_keywords.includes('cung'));
});
