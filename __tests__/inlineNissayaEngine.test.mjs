import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const dbDir = path.join(rootDir, 'server_api', 'db');

const {
  InlineNissayaEngine,
  parseMyNissayaPairs,
  computeAlignmentMetrics,
  decodeZlibOrText,
  MAX_PACK_CACHE,
} = require(path.join(rootDir, 'server_api', 'inlineNissayaEngine.js'));

const Database = require(path.join(rootDir, 'server_api', 'node_modules', 'better-sqlite3'));
const Fastify = require(path.join(rootDir, 'server_api', 'node_modules', 'fastify'));

function createTempEngine(t) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inline-nissaya-test-'));
  const dbPath = path.join(tmpDir, 'inline_nissaya.db');
  const prevEnv = process.env.INLINE_NISSAYA_DB_PATH;
  process.env.INLINE_NISSAYA_DB_PATH = dbPath;

  const engine = new InlineNissayaEngine({ dbDir });
  t.after(() => {
    engine.close();
    if (prevEnv === undefined) {
      delete process.env.INLINE_NISSAYA_DB_PATH;
    } else {
      process.env.INLINE_NISSAYA_DB_PATH = prevEnv;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
  return { engine, dbPath };
}

test('inline_nissaya.db initializes in WAL mode with metadata columns and bounded LRU', (t) => {
  const { engine, dbPath } = createTempEngine(t);
  assert.ok(fs.existsSync(dbPath), 'inline_nissaya.db should be created');

  const verifyDb = new Database(dbPath, { readonly: true });
  const modeRow = verifyDb.prepare('PRAGMA journal_mode').get();
  assert.equal(String(modeRow.journal_mode).toLowerCase(), 'wal');
  const cols = new Set(verifyDb.prepare('PRAGMA table_info(inline_nissaya_packs)').all().map((c) => c.name));
  for (const col of ['book_code', 'chapter_index', 'lang', 'source', 'model', 'provider', 'aligned_sentences', 'total_sentences', 'updated_at', 'data_z']) {
    assert.ok(cols.has(col), `inline_nissaya_packs must have column '${col}'`);
  }
  verifyDb.close();

  for (let i = 0; i < MAX_PACK_CACHE + 15; i++) {
    engine._lruSet(engine.packCache, `book#0#${i}`, { source: 'ai', coverage: 1, paragraphs: {} }, MAX_PACK_CACHE);
  }
  assert.equal(engine.packCache.size, MAX_PACK_CACHE);
});

test('decodeZlibOrText handles both zlib-compressed buffers and plain UTF-8 strings', () => {
  const zlib = require('zlib');
  const sample = 'agginā@na+agginā';
  const compressed = zlib.deflateSync(Buffer.from(sample, 'utf8'));
  assert.equal(decodeZlibOrText(compressed), sample);
  assert.equal(decodeZlibOrText(Buffer.from(sample, 'utf8')), sample);
  assert.equal(decodeZlibOrText(sample), sample);
});

test('parseMyNissayaPairs parses Myanmar Nissaya into [[burmese, roman_pali]]', () => {
  const raw = 'တေန သမယေန: ထိုအခါ၌။ | ဘဂဝါ: ဘုန်းတော်ကြီးသော။ | ဗုဒ္ဓေါ: မြတ်စွာဘုရားသည်။';
  const pairs = parseMyNissayaPairs(raw);
  assert.deepEqual(pairs, [
    ['ထိုအခါ၌။', 'tena samayena'],
    ['ဘုန်းတော်ကြီးသော။', 'bhagavā'],
    ['မြတ်စွာဘုရားသည်။', 'buddho'],
  ]);
});

test('getChapterInlineNissaya returns unaligned (no inaccurate DPD guesses) when not in inline_nissaya.db, and canonical prebuilt for my_nissaya', (t) => {
  const { engine } = createTempEngine(t);

  const res = engine.getChapterInlineNissaya('vin01m.mul', 0, ['en', 'my_nissaya']);
  assert.equal(res.book, 'vin01m.mul');
  assert.equal(res.chapter, 0);
  assert.equal(typeof res.serverAiConfigured, 'boolean');

  // English is not yet in inline_nissaya.db -> unaligned with empty paragraphs
  assert.equal(res.langs.en.source, 'unaligned');
  assert.equal(res.langs.en.aligned, false);
  assert.deepEqual(res.langs.en.paragraphs, {});
  assert.ok(res.langs.en.totalSentences > 0);

  // Canonical my_nissaya is prebuilt directly without AI
  assert.equal(res.langs.my_nissaya.source, 'prebuilt');
  assert.equal(res.langs.my_nissaya.aligned, true);
  assert.ok(res.langs.my_nissaya.coverage >= 0.9);
  assert.ok(Object.keys(res.langs.my_nissaya.paragraphs).length > 0);
});

test('enhanceChapterInlineNissaya rejects missing API key with statusCode 400', async (t) => {
  const { engine } = createTempEngine(t);
  const savedKeys = {
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    GOOGLE_API_KEY: process.env.GOOGLE_API_KEY,
    OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
  };
  delete process.env.GEMINI_API_KEY;
  delete process.env.GOOGLE_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.OPENAI_API_KEY;
  t.after(() => {
    for (const [k, v] of Object.entries(savedKeys)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  await assert.rejects(
    () => engine.enhanceChapterInlineNissaya('vin01m.mul', 0, { lang: 'en', paraStart: 4, paraEnd: 4 }),
    (err) => err.statusCode === 400 && /No AI API key/i.test(err.message)
  );
});

test('buildSentenceDpdGlossary extracts DPD glosses and computeAlignmentMetrics rejects positional word zipping', (t) => {
  const { engine } = createTempEngine(t);
  const pali =
    '‘‘samaṇo khalu, bho, gotamo sakyaputto sakyakulā pabbajito verañjāyaṃ viharati naḷerupucimandamūle mahatā bhikkhusaṅghena saddhiṃ pañcamattehi bhikkhusatehi.';
  const trans =
    '“The ascetic Gotama, the Sakyan, who has gone forth from the Sakyan clan, is dwelling at Verañjā, at the foot of the Nimba tree of Naḷeru, together with a great Saṅgha of five hundred bhikkhus.';

  const glossary = engine.buildSentenceDpdGlossary(pali);
  assert.match(glossary['samaṇo'] || '', /ascetic/i);
  assert.match(glossary['naḷerupucimandamūle'] || '', /neem/i);
  assert.match(glossary['sakyakulā'] || '', /sakyan/i);
  assert.match(glossary['viharati'] || '', /dwell/i);

  const badZipped = [
    ['“The', 'samaṇo'],
    ['ascetic', 'khalu'],
    ['Gotama, the', 'bho'],
    ['Sakyan,', 'gotamo'],
    ['who', 'sakyaputto'],
    ['has', 'sakyakulā'],
    ['gone', 'pabbajito'],
    ['forth', 'verañjāyaṃ'],
    ['from', 'viharati'],
    ['the', 'naḷerupucimandamūle'],
    ['Sakyan', 'mahatā'],
    ['clan,', 'bhikkhusaṅghena'],
    ['is', 'saddhiṃ'],
    ['dwelling', 'pañcamattehi'],
    ['at', 'bhikkhusatehi.'],
    ['Verañjā, at the foot of the Nimba tree of Naḷeru, together with a great Saṅgha of five hundred bhikkhus.', ''],
  ];
  const badMetrics = computeAlignmentMetrics(pali, trans, badZipped);
  assert.equal(badMetrics.passed, false, 'Blind positional zipping must be rejected');
  assert.ok(badMetrics.badFunctionPairs >= 5);

  const goodSemantic = [
    ['“The ascetic', 'samaṇo'],
    ['Gotama,', 'gotamo'],
    ['the Sakyan,', 'sakyaputto'],
    ['who has gone forth', 'pabbajito'],
    ['from the Sakyan clan,', 'sakyakulā'],
    ['is dwelling', 'viharati'],
    ['at Verañjā,', 'verañjāyaṃ'],
    ['at the foot of the Nimba tree of Naḷeru,', 'naḷerupucimandamūle'],
    ['together with', 'saddhiṃ'],
    ['a great Saṅgha', 'mahatā bhikkhusaṅghena'],
    ['of five hundred bhikkhus.', 'pañcamattehi bhikkhusatehi'],
  ];
  const goodMetrics = computeAlignmentMetrics(pali, trans, goodSemantic);
  assert.equal(goodMetrics.passed, true, `Expected good alignment to pass: ${JSON.stringify(goodMetrics)}`);
  assert.equal(goodMetrics.paliGroundedPct, 100);
});

test('enhanceChapterInlineNissaya passes dpd_glossary, retries failed sentences, leaves unfixable unaligned, saves to inline_nissaya.db, and skips cached on resume', async (t) => {
  const { engine } = createTempEngine(t);

  let callCount = 0;
  let sawDpdGlossary = false;

  const mockLlmCaller = async ({ payload }) => {
    callCount++;
    const items = payload.map((s) => {
      if (s.dpd_glossary && Object.keys(s.dpd_glossary).length > 0) sawDpdGlossary = true;

      if (s.id === 'p4_l1') {
        return {
          id: 'p4_l1',
          pairs: [
            ['At that time', 'tena samayena'],
            ['the Blessed One', 'buddho bhagavā'],
            ['was dwelling', 'viharati'],
            ['at Verañjā,', 'verañjāyaṃ'],
            ['at the foot of the Nimba tree of Naḷeru,', 'naḷerupucimandamūle'],
            ['together with', 'saddhiṃ'],
            ['a great', 'mahatā'],
            ['Saṅgha', 'bhikkhusaṅghena'],
            ['of five hundred bhikkhus.', 'pañcamattehi bhikkhusatehi'],
          ],
        };
      }
      if (s.id === 'p4_l2') {
        // Pass 1: fail verbatim check; Pass 2 (repair retry): succeed!
        if (!s.previous_error) {
          return { id: 'p4_l2', pairs: [['Altered paraphrase', 'verañjo brāhmaṇo']] };
        }
        const firstWord = s.pali.split(/\s+/).find((w) => /[a-z]/i.test(w)) || 'verañjo';
        return { id: 'p4_l2', pairs: [[s.trans, firstWord.replace(/[^a-zāīūṅñṭḍṇḷṃ]/gi, '').toLowerCase()]] };
      }
      // Deliberately always fail grounding even on retry -> must stay cleanly unaligned
      return {
        id: s.id,
        pairs: [[s.trans, 'inventedpalitokenxyz']],
      };
    });
    return {
      items,
      model: 'gemini-flash-lite-latest',
      usage: { promptTokens: 150, completionTokens: 90 },
    };
  };

  const enhanced = await engine.enhanceChapterInlineNissaya('vin01m.mul', 0, {
    lang: 'en',
    paraStart: 4,
    paraEnd: 4,
    provider: 'gemini',
    apiKey: 'test-key-123',
    llmCaller: mockLlmCaller,
  });

  assert.equal(enhanced.book, 'vin01m.mul');
  assert.equal(enhanced.chapter, 0);
  assert.equal(enhanced.lang, 'en');
  assert.equal(enhanced.source, 'ai');
  assert.equal(enhanced.aligned, true);
  assert.equal(sawDpdGlossary, true, 'Expected DPD glossary definitions to be passed to LLM');
  assert.equal(enhanced.stats.aiValidated, 2, 'Expected p4_l1 + repaired p4_l2 to validate');
  assert.equal(enhanced.stats.repaired, 1, 'Expected 1 sentence fixed via repair retry');
  assert.equal(enhanced.stats.unalignedFallback, enhanced.stats.totalSentences - 2);

  const p4 = enhanced.paragraphs['4'];
  assert.equal(p4[0].source, 'ai');
  assert.equal(p4[1].source, 'ai');
  if (p4.length > 2) {
    assert.equal(p4[2].source, 'unaligned');
    assert.equal(p4[2].pairs[0][1], '');
  }

  // Clear RAM LRU to prove subsequent GET reads persisted AI pack from inline_nissaya.db
  engine.packCache.clear();
  const reloaded = engine.getChapterInlineNissaya('vin01m.mul', 0, ['en']);
  assert.equal(reloaded.langs.en.source, 'ai');
  assert.equal(reloaded.langs.en.aligned, true);
  assert.equal(reloaded.langs.en.model, 'gemini-flash-lite-latest');
  assert.equal(reloaded.langs.en.paragraphs['4'][0].source, 'ai');

  // Status summary should reflect 1 aligned chapter
  const stats = engine.getDbStats();
  assert.equal(stats.totalChapters, 1);
  assert.equal(stats.totalAlignedSentences, 2);

  // Resume run on already-aligned sentences (if all aligned) skips LLM calls
  const prevCalls = callCount;
  let resumeCalls = 0;
  await engine.enhanceChapterInlineNissaya('vin01m.mul', 0, {
    lang: 'en',
    paraStart: 4,
    paraEnd: 4,
    provider: 'gemini',
    apiKey: 'test-key-123',
    llmCaller: async ({ payload }) => {
      resumeCalls++;
      // p4_l1 and p4_l2 must NOT be re-sent on incremental resume!
      const ids = payload.map((x) => x.id);
      assert.ok(!ids.includes('p4_l1'), 'Already-aligned p4_l1 should be skipped on resume');
      assert.ok(!ids.includes('p4_l2'), 'Already-aligned p4_l2 should be skipped on resume');
      return { items: [], model: 'gemini-flash-lite-latest', usage: { promptTokens: 0, completionTokens: 0 } };
    },
  });
  assert.ok(prevCalls >= 2);
  if (p4.length === 2) {
    assert.equal(resumeCalls, 0);
  }
});

test('server.js registers inline-nissaya status, GET, and POST enhance routes matching contract', async (t) => {
  const serverSrc = fs.readFileSync(path.join(rootDir, 'server_api', 'server.js'), 'utf8');
  assert.match(serverSrc, /\/api\/inline-nissaya\/status['"]/);
  assert.match(serverSrc, /\/api\/book\/:code\/chapter\/:chapterIndex\/inline-nissaya['"]/);
  assert.match(serverSrc, /\/api\/book\/:code\/chapter\/:chapterIndex\/inline-nissaya\/enhance['"]/);

  const { engine } = createTempEngine(t);
  const app = Fastify();
  app.get('/api/inline-nissaya/status', async () => engine.getDbStats());
  app.get('/api/book/:code/chapter/:chapterIndex/inline-nissaya', async (req) => {
    const chapIdx = parseInt(req.params.chapterIndex, 10);
    const langs = String(req.query.langs || 'en').split(',').map((s) => s.trim()).filter(Boolean);
    return engine.getChapterInlineNissaya(req.params.code, chapIdx, langs);
  });

  const statusRes = await app.inject({ method: 'GET', url: '/api/inline-nissaya/status' });
  assert.equal(statusRes.statusCode, 200);
  assert.equal(statusRes.json().totalChapters, 0);

  const getRes = await app.inject({
    method: 'GET',
    url: '/api/book/s0502m.mul/chapter/0/inline-nissaya?langs=en',
  });
  assert.equal(getRes.statusCode, 200);
  const body = getRes.json();
  assert.equal(body.book, 's0502m.mul');
  assert.equal(body.chapter, 0);
  assert.equal(body.langs.en.source, 'unaligned');
  assert.equal(body.langs.en.aligned, false);

  await app.close();
});
