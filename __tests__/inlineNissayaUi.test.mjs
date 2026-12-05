import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { transform } = require('sucrase');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const ROOT_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function compileModule(relPath, stubs = {}) {
  const fullPath = path.join(ROOT_DIR, relPath);
  const src = fs.readFileSync(fullPath, 'utf8');
  const { code } = transform(src, { transforms: ['jsx', 'imports'], filePath: fullPath });
  const mod = { exports: {} };
  const localRequire = (spec) =>
    Object.prototype.hasOwnProperty.call(stubs, spec) ? stubs[spec] : require(spec);
  new Function('exports', 'require', 'module', '__filename', '__dirname', code)(
    mod.exports,
    localRequire,
    mod,
    fullPath,
    path.dirname(fullPath)
  );
  return mod.exports;
}

function loadApiModule() {
  return compileModule('services/api.js', {
    './transliterate': compileModule('services/transliterate.js', {}),
    './dpdFeedback': compileModule('services/dpdFeedback.js', {}),
  });
}

function loadReaderViewExports({
  cachedInlineNissaya = null,
  convertPaliScriptMock = (s, script) => (script === 'roman' ? s : `[${script}:${s}]`),
} = {}) {
  const noopComp = () => null;
  const iconProxy = new Proxy(
    {},
    {
      get: (_, prop) => (props) =>
        React.createElement('span', { 'data-icon': String(prop), className: props?.className || '' }),
    }
  );
  return compileModule('components/Reader/ReaderView.jsx', {
    react: Object.assign({}, React, { __esModule: true, default: React }),
    'lucide-react': iconProxy,
    './WelcomeView': { __esModule: true, default: noopComp },
    './MeditationLoader': { __esModule: true, default: noopComp },
    './BookTocView': { __esModule: true, default: noopComp },
    './LinkedDefinitionModal': { __esModule: true, default: noopComp },
    '../AiChat/AiChatView': { __esModule: true, default: noopComp },
    '../../context/TabContext': { useTabs: () => ({}) },
    '../../context/ThemeSettingsContext': {
      useThemeSettings: () => ({}),
      getDefaultTranslationColorsForTheme: (theme = 'classic', slot = 0) => ({
        text: `#slot${slot}`,
        border: `#slot${slot}`,
        bg: '',
      }),
    },
    '../../context/DictionaryContext': { useDictionary: () => ({}) },
    '../../services/transliterate': {
      transliterateHtml: (h) => h,
      convertPaliScript: convertPaliScriptMock,
      highlightHtmlText: (h) => h,
      highlightTranslationText: (t) => t,
      capitalizePali: (s) => s,
      convertAnyToRoman: (s) => s,
      cleanDictionaryQuery: (s) => s,
    },
    '../../services/scroll': { smartScrollTo: () => {}, cancelSmartScroll: () => {} },
    '../../services/api': {
      fetchChapterTranslations: async () => ({}),
      fetchPaliSentences: async () => ({}),
      fetchChapterLinks: async () => ({}),
      fetchChapterBundle: async () => null,
      fetchInlineNissaya: async () => cachedInlineNissaya,
      getCachedInlineNissaya: () => cachedInlineNissaya,
      enhanceInlineNissaya: async () => ({}),
      isLocalDynamicHost: () => false,
      getCachedChapterTranslations: () => ({
        translations: { en: { 0: 'At that time.' } },
        sentences: { en: { 0: [{ line_id: 1, translation: 'At that time.' }] } },
      }),
      getCachedPaliSentences: () => ({ 0: [{ line: 1, text: 'Tena samayena.' }] }),
      getCachedChapterLinks: () => null,
      prefetchLinkedPreview: () => {},
      prefetchLinkedPreviewsBatch: async () => {},
    },
  });
}

test('ThemeSettingsContext accepts nissaya in translationGranularity validation and preserves sentence default', () => {
  const src = fs.readFileSync(path.join(ROOT_DIR, 'context/ThemeSettingsContext.jsx'), 'utf8');
  assert.match(src, /translationGranularity:\s*'sentence'/);
  assert.match(src, /\['para',\s*'sentence',\s*'nissaya'\]\.includes\(merged\.translationGranularity\)/);
  assert.match(src, /\['para',\s*'sentence',\s*'nissaya'\]\.includes\(finalVal\)/);
});

test('LanguageMenu renders 3 translation unit buttons including Inline Nissaya with tooltip in web & offline modes', () => {
  const iconProxy = new Proxy(
    {},
    {
      get: (_, prop) => (props) =>
        React.createElement('span', { 'data-icon': String(prop), className: props?.className || '' }),
    }
  );
  const noop = () => {};
  const loadMenu = (granularity) =>
    compileModule('components/LanguageMenu.jsx', {
      react: Object.assign({}, React, { __esModule: true, default: React }),
      'lucide-react': iconProxy,
      '../context/ThemeSettingsContext': {
        useThemeSettings: () => ({
          settings: {
            theme: 'classic',
            paliScript: 'roman',
            translationDisplayMode: 'stack',
            translationGranularity: granularity,
            showTranslationBorders: true,
            showBookLinks: true,
            translations: { pali: true, english: true },
            translationOrder: ['pali', 'english'],
            translationColors: {},
          },
          updateSetting: noop,
          isLanguageMenuOpen: true,
          setIsLanguageMenuOpen: noop,
        }),
        getDefaultTranslationSlotColor: () => '#2563eb',
      },
      '../services/transliterate': {
        PALI_SCRIPTS_LIST: [{ id: 'roman', label: 'Roman', native: 'Roman' }],
      },
      '../services/api': {
        invalidateSearchDatabasesCache: noop,
      },
    });

  const webMenu = loadMenu('nissaya');
  const webHtml = renderToStaticMarkup(React.createElement(webMenu.default, { forceOfflineMode: false }));
  assert.match(webHtml, /grid-cols-3/);
  assert.match(webHtml, /As Paragraph/);
  assert.match(webHtml, /As Sentence/);
  assert.match(webHtml, /Inline Nissaya/);
  assert.match(webHtml, /title="At that time \(tena samayena\)\.\.\."/);
  // Active highlight applied to Inline Nissaya button
  const nissayaBtn = webHtml.match(/<button[^>]*title="At that time \(tena samayena\)\.\.\."[^>]*>/);
  assert.ok(nissayaBtn, 'Inline Nissaya button rendered');
  assert.match(nissayaBtn[0], /bg-\[var\(--accent\)\]/);

  // Offline mode also renders cleanly with 3 buttons
  const offlineMenu = loadMenu('sentence');
  const offlineHtml = renderToStaticMarkup(
    React.createElement(offlineMenu.default, {
      forceOfflineMode: true,
      initialOfflineState: { installedCodes: ['en'], ftsCodes: ['en'] },
    })
  );
  assert.match(offlineHtml, /Inline Nissaya/);
  assert.match(offlineHtml, /title="At that time \(tena samayena\)\.\.\."/);
});

test('TabContext resolveBundlePrefsFromSettings treats nissaya like sentence-aligned fetching', () => {
  const tabCtxMod = compileModule('context/TabContext.jsx', {
    react: Object.assign({}, React, { __esModule: true, default: React }),
    '../services/api': {
      fetchBook: async () => ({}),
      fetchChapter: async () => ({}),
      fetchChapterBundle: async () => null,
      isLocalDynamicHost: () => true,
      fetchMat: async () => null,
      fetchMatJump: async () => null,
      fetchInlineNissaya: async () => null,
      lookupBookInfo: () => null,
      fetchBookTocOnly: async () => ({}),
    },
    '../services/transliterate': {
      splitScriptCode: (c) => ({ bookCode: c, prefix: null }),
    },
    './ThemeSettingsContext': {
      useThemeSettings: () => ({ settings: {}, updateSetting: () => {} }),
    },
  });

  const nissayaSettings = {
    translationGranularity: 'nissaya',
    translations: { pali: true, english: true, vietnamese: true },
    translationOrder: ['pali', 'english', 'vietnamese'],
  };
  const prefs = tabCtxMod.resolveBundlePrefsFromSettings(nissayaSettings);
  assert.deepEqual(prefs, {
    langs: ['en', 'vi'],
    sentences: true,
    paliSentences: true,
  });
  assert.equal(tabCtxMod.shouldPrefetchInlineNissaya(nissayaSettings, prefs.langs), true);

  const paraSettings = {
    translationGranularity: 'para',
    translations: { pali: true, english: true },
    translationOrder: ['pali', 'english'],
  };
  const paraPrefs = tabCtxMod.resolveBundlePrefsFromSettings(paraSettings);
  assert.equal(paraPrefs.sentences, false);
  assert.equal(paraPrefs.paliSentences, false);
  assert.equal(tabCtxMod.shouldPrefetchInlineNissaya(paraSettings, paraPrefs.langs), false);
});

test('services/api.js fetchInlineNissaya uses bounded LRU cache, dedupes, and fails safely offline', async () => {
  const apiMod = loadApiModule();
  const prevWindow = globalThis.window;
  const prevFetch = globalThis.fetch;

  let fetchCalls = 0;
  globalThis.window = { location: { hostname: 'tipitakapali.org' } };
  globalThis.fetch = async (url) => {
    fetchCalls++;
    const u = String(url);
    assert.ok(u.startsWith('https://api.tipitakapali.org/api/book/vin01m.mul/chapter/0/inline-nissaya?langs='));
    if (u.includes('langs=zz')) {
      return { ok: false, status: 404, json: async () => ({ error: 'not found' }) };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        book: 'vin01m.mul',
        chapter: 0,
        langs: {
          en: {
            source: 'dpd',
            coverage: 0.9,
            paragraphs: { 4: [{ line: 1, pairs: [['At that time,', 'tena samayena']], source: 'dpd', coverage: 0.9 }] },
          },
        },
      }),
    };
  };

  try {
    const res1 = await apiMod.fetchInlineNissaya('vin01m.mul', 0, ['en']);
    assert.equal(fetchCalls, 1);
    assert.equal(res1.langs.en.source, 'dpd');

    // Cache hit avoids second fetch
    const res2 = await apiMod.fetchInlineNissaya('vin01m.mul', 0, ['en']);
    assert.equal(fetchCalls, 1);
    assert.deepEqual(res2, res1);

    // Sync cache helper returns data
    const syncHit = apiMod.getCachedInlineNissaya('vin01m.mul', 0, ['en']);
    assert.equal(syncHit.langs.en.source, 'dpd');

    // Non-ok response on offline/static host returns null safely without throwing
    const missing = await apiMod.fetchInlineNissaya('vin01m.mul', 0, ['zz']);
    assert.equal(missing, null);

    // Network error returns null safely without throwing
    globalThis.fetch = async () => {
      throw new Error('Network offline');
    };
    const offlineErr = await apiMod.fetchInlineNissaya('vin01m.mul', 1, ['en']);
    assert.equal(offlineErr, null);
  } finally {
    globalThis.window = prevWindow;
    globalThis.fetch = prevFetch;
  }
});

test('services/api.js enhanceInlineNissaya reads Ani AI localStorage key, lets VPS handle empty key, and updates cache', async () => {
  const apiMod = loadApiModule();
  const prevWindow = globalThis.window;
  const prevLocalStorage = globalThis.localStorage;
  const prevFetch = globalThis.fetch;

  const postedBodies = [];
  globalThis.window = { location: { hostname: 'localhost' } };
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };

  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.includes('/inline-nissaya?')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          book: 'vin01m.mul',
          chapter: 0,
          langs: {
            en: { source: 'dpd', coverage: 0.7, paragraphs: { 4: [{ line: 1, pairs: [['old', 'tena']], source: 'dpd' }] } },
          },
        }),
      };
    }
    if (u.endsWith('/inline-nissaya/enhance')) {
      const body = JSON.parse(init.body);
      postedBodies.push(body);
      if (body.lang === 'bad') {
        return {
          ok: false,
          status: 400,
          json: async () => ({ error: 'No AI API key configured on client or server.' }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          book: 'vin01m.mul',
          chapter: 0,
          lang: body.lang,
          source: 'ai',
          paragraphs: {
            4: [{ line: 1, pairs: [['At that time,', 'tena samayena']], source: 'ai', coverage: 1.0 }],
          },
          stats: { coverage: 1.0 },
        }),
      };
    }
    throw new Error(`Unexpected URL: ${u}`);
  };

  try {
    await apiMod.fetchInlineNissaya('vin01m.mul', 0, ['en']);

    // 1. Empty localStorage -> omits apiKey/provider/model so VPS key handles it
    await apiMod.enhanceInlineNissaya('vin01m.mul', 0, 'en');
    assert.deepEqual(postedBodies[0], { lang: 'en' });

    // Cache updated to AI source & new pairs
    const updatedCache = apiMod.getCachedInlineNissaya('vin01m.mul', 0, ['en']);
    assert.equal(updatedCache.langs.en.source, 'ai');
    assert.equal(updatedCache.langs.en.paragraphs[4][0].pairs[0][0], 'At that time,');

    // 2. Saved Ani AI config in localStorage -> forwarded in POST body
    store.set(
      'tipitaka_ai_settings_v3',
      JSON.stringify({
        provider: 'openrouter',
        apiKey: 'sk-test-123',
        answerModel: 'google/gemini-2.5-flash',
      })
    );
    await apiMod.enhanceInlineNissaya('vin01m.mul', 0, 'en', { paraStart: 4, paraEnd: 6 });
    assert.deepEqual(postedBodies[1], {
      lang: 'en',
      paraStart: 4,
      paraEnd: 6,
      provider: 'openrouter',
      apiKey: 'sk-test-123',
      model: 'google/gemini-2.5-flash',
    });

    // 3. HTTP 400 surfaces clear error with status
    await assert.rejects(
      () => apiMod.enhanceInlineNissaya('vin01m.mul', 0, 'bad'),
      (err) => err.status === 400 && /No AI API key/i.test(err.message)
    );
  } finally {
    globalThis.window = prevWindow;
    globalThis.localStorage = prevLocalStorage;
    globalThis.fetch = prevFetch;
  }
});

test('formatInlineNissayaHtml renders pairs, places trailing punctuation outside parens, escapes HTML, and converts script', () => {
  const { formatInlineNissayaHtml } = loadReaderViewExports();

  const html = formatInlineNissayaHtml([
    ['at Verañjā,', 'verañjāyaṃ'],
    ['dwelt', 'viharati'],
    ['and', ''],
    ['<script>alert("x")</script>;', 'dhamma"test'],
  ]);

  assert.match(html, /<span class="reader-inissaya-pair"><span class="reader-inissaya-target">at Verañjā<\/span> <span class="reader-inissaya-pali">\(<span class="reader-inissaya-pali-text" lang="pi" data-pali-raw="verañjāyaṃ">verañjāyaṃ<\/span>\)<\/span>,<\/span>/);
  assert.match(html, /<span class="reader-inissaya-pair"><span class="reader-inissaya-target">and<\/span><\/span>/);
  // Empty pali omits .reader-inissaya-pali for the 'and' pair
  assert.equal((html.match(/reader-inissaya-pali-text/g) || []).length, 3);
  // HTML properly escaped
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;/);
  assert.match(html, /data-pali-raw="dhamma&quot;test"/);

  // Script conversion preserves Roman data-pali-raw while converting display text
  const myHtml = formatInlineNissayaHtml([['at Verañjā,', 'verañjāyaṃ']], 'myanmar');
  assert.match(myHtml, /data-pali-raw="verañjāyaṃ">\[myanmar:verañjāyaṃ\]<\/span>/);
});

test('injectTranslationsIntoHtml renders inline nissaya in nissaya mode and falls back cleanly when missing', () => {
  const { injectPaliSentencesIntoHtml, injectTranslationsIntoHtml } = loadReaderViewExports();

  const rawPaliHtml =
    '<p class="bodytext" data-para="1" data-pindex="0"><strong class="paranum">1</strong>. Tena samayena. <span class="pb" data-ed="M" data-page="1">M.1</span> Verañjāyaṃ viharati.</p>';
  const paliSents = {
    0: [
      { line: 1, text: 'Tena samayena.' },
      { line: 2, text: 'Verañjāyaṃ viharati.' },
    ],
  };
  const paliHtml = injectPaliSentencesIntoHtml(rawPaliHtml, paliSents, { showSentenceNumbers: false });
  const trans = {
    en: { 0: 'At that time. He dwelt at Verañjā.' },
    vi: { 0: 'Một thời. Ngài trú tại Verañjā.' },
  };
  const transSents = {
    en: {
      0: [
        { line_id: 1, translation: 'At that time.' },
        { line_id: 2, translation: 'He dwelt at Verañjā.' },
      ],
    },
    vi: {
      0: [
        { line_id: 1, translation: 'Một thời.' },
        { line_id: 2, translation: 'Ngài trú tại Verañjā.' },
      ],
    },
  };
  const inlineNissaya = {
    en: {
      source: 'dpd',
      paragraphs: {
        0: [
          { line: 1, pairs: [['At that time.', 'tena samayena']] },
          // Sentence 2 intentionally omitted to verify per-sentence fallback!
        ],
      },
    },
    // vi omitted entirely to verify per-language fallback!
  };

  const out = injectTranslationsIntoHtml(
    paliHtml,
    trans,
    [
      { id: 'pali', type: 'pali' },
      { id: 'english', type: 'trans', lang: 'en' },
      { id: 'vietnamese', type: 'trans', lang: 'vi' },
    ],
    true,
    'stack',
    {},
    null,
    true,
    transSents,
    'classic',
    { nissayaMode: true, inlineNissaya, paliScript: 'roman' }
  );

  assert.match(out, /reader-inissaya-pali-text/);
  assert.match(out, /At that time/);
  assert.match(out, /tena samayena/);
  // Sentence 2 of en falls back to normal sentence text
  assert.match(out, /He dwelt at Verañjā\./);
  // Missing vi language falls back to normal sentence text
  assert.match(out, /Một thời\./);
  // Page breaks preserved
  assert.match(out, /data-ed="M"/);
});

test('resolveClickTransContext + extractWordAtOffset overrides surrounding data-trans-lang inside .reader-inissaya-pali-text', () => {
  const { resolveClickTransContext, extractWordAtOffset } = loadReaderViewExports();

  const fakePaliSpan = {
    closest: (sel) => (sel === '.reader-inissaya-pali-text' ? fakePaliSpan : sel === '[data-trans-lang]' ? fakeTransBlock : null),
  };
  const fakeTransBlock = {
    getAttribute: (attr) => (attr === 'data-trans-lang' ? 'th' : null),
  };
  const fakeTextNode = {
    parentElement: fakePaliSpan,
  };

  const ctx = resolveClickTransContext(fakeTextNode, fakePaliSpan);
  assert.equal(ctx.transLang, 'pi');

  // Outside .reader-inissaya-pali-text, surrounding data-trans-lang is preserved
  const fakeTargetSpan = {
    closest: (sel) => (sel === '[data-trans-lang]' ? fakeTransBlock : null),
  };
  const targetCtx = resolveClickTransContext({ parentElement: fakeTargetSpan }, fakeTargetSpan);
  assert.equal(targetCtx.transLang, 'th');

  // Delimiter-based pi extraction works cleanly on Roman and Myanmar Pali words
  const romanWord = extractWordAtOffset('verañjāyaṃ viharati', 3, ctx.transLang);
  assert.equal(romanWord.word, 'verañjāyaṃ');
  const myanmarPaliWord = extractWordAtOffset('ဝေရဉ္ဇာယံ ဝိဟရတိ', 2, ctx.transLang);
  assert.equal(myanmarPaliWord.word, 'ဝေရဉ္ဇာယံ');
});

test('ChapterBlock renders compact Inline Nissaya learner bar online and hides AI Align offline', () => {
  const prevOffline = process.env.NEXT_PUBLIC_OFFLINE_APP;
  const sampleHtml = '<p class="bodytext" data-para="1" data-pindex="0">Evaṃ me sutaṃ.</p>';

  try {
    process.env.NEXT_PUBLIC_OFFLINE_APP = 'false';
    const unalignedExports = loadReaderViewExports({
      cachedInlineNissaya: { langs: { en: { source: 'unaligned', aligned: false, paragraphs: {} } } },
    });
    const unalignedMarkup = renderToStaticMarkup(
      React.createElement(unalignedExports.ChapterBlock, {
        chapter: { chapter_index: 0, title: 'Verañjakaṇḍaṃ' },
        bookCode: 'vin01m.mul',
        html: sampleHtml,
        isLoading: false,
        onVisible: () => {},
        isCurrentOrTarget: true,
        paliScript: 'roman',
        activeLangs: ['en'],
        orderedLayers: [
          { id: 'pali', type: 'pali' },
          { id: 'english', type: 'trans', lang: 'en' },
        ],
        isPaliEnabled: true,
        translationDisplayMode: 'stack',
        sentenceMode: true,
        nissayaMode: true,
        showBookLinks: false,
      })
    );
    assert.match(unalignedMarkup, /reader-inissaya-bar/);
    assert.match(unalignedMarkup, /Inline Nissaya · Not Yet Aligned/);
    assert.match(unalignedMarkup, /Align Chapter with AI/);

    // AI Aligned badge (with persisted paragraphs)
    const aiExports = loadReaderViewExports({
      cachedInlineNissaya: {
        langs: {
          en: {
            source: 'ai',
            aligned: true,
            paragraphs: { 0: [{ line: 1, pairs: [['Thus have I heard.', 'evaṃ me sutaṃ']], source: 'ai' }] },
          },
        },
      },
    });
    const aiMarkup = renderToStaticMarkup(
      React.createElement(aiExports.ChapterBlock, {
        chapter: { chapter_index: 0, title: 'Verañjakaṇḍaṃ' },
        bookCode: 'vin01m.mul',
        html: sampleHtml,
        isLoading: false,
        onVisible: () => {},
        isCurrentOrTarget: true,
        paliScript: 'roman',
        activeLangs: ['en'],
        orderedLayers: [{ id: 'english', type: 'trans', lang: 'en' }],
        isPaliEnabled: false,
        translationDisplayMode: 'stack',
        sentenceMode: true,
        nissayaMode: true,
        showBookLinks: false,
      })
    );
    assert.match(aiMarkup, /Inline Nissaya · AI Aligned/);
    assert.match(aiMarkup, /Re-align with AI/);

    // Offline hides AI Align button
    process.env.NEXT_PUBLIC_OFFLINE_APP = 'true';
    const offlineMarkup = renderToStaticMarkup(
      React.createElement(unalignedExports.ChapterBlock, {
        chapter: { chapter_index: 0, title: 'Verañjakaṇḍaṃ' },
        bookCode: 'vin01m.mul',
        html: sampleHtml,
        isLoading: false,
        onVisible: () => {},
        isCurrentOrTarget: true,
        paliScript: 'roman',
        activeLangs: ['en'],
        orderedLayers: [{ id: 'english', type: 'trans', lang: 'en' }],
        isPaliEnabled: false,
        translationDisplayMode: 'stack',
        sentenceMode: true,
        nissayaMode: true,
        showBookLinks: false,
      })
    );
    assert.match(offlineMarkup, /reader-inissaya-bar/);
    assert.doesNotMatch(offlineMarkup, /Align Chapter with AI/);

    // When nissayaMode=false, learner bar is NOT rendered
    const sentenceMarkup = renderToStaticMarkup(
      React.createElement(unalignedExports.ChapterBlock, {
        chapter: { chapter_index: 0, title: 'Verañjakaṇḍaṃ' },
        bookCode: 'vin01m.mul',
        html: sampleHtml,
        isLoading: false,
        onVisible: () => {},
        isCurrentOrTarget: true,
        paliScript: 'roman',
        activeLangs: ['en'],
        orderedLayers: [{ id: 'english', type: 'trans', lang: 'en' }],
        isPaliEnabled: false,
        translationDisplayMode: 'stack',
        sentenceMode: true,
        nissayaMode: false,
        showBookLinks: false,
      })
    );
    assert.doesNotMatch(sentenceMarkup, /reader-inissaya-bar/);
  } finally {
    if (prevOffline === undefined) delete process.env.NEXT_PUBLIC_OFFLINE_APP;
    else process.env.NEXT_PUBLIC_OFFLINE_APP = prevOffline;
  }
});

test('app/globals.css styles .reader-inissaya-* across all 6 themes', () => {
  const css = fs.readFileSync(path.join(ROOT_DIR, 'app/globals.css'), 'utf8');
  for (const selector of [
    '[data-theme="white"]',
    '[data-theme="classic"]',
    '[data-theme="sepia"]',
    '[data-theme="dark"]',
    '[data-theme="oled"]',
    '[data-theme="dusk"]',
    '.reader-inissaya-bar',
    '.reader-inissaya-pair:hover',
    '.reader-inissaya-target',
    '.reader-inissaya-pali',
    '.reader-inissaya-pali-text',
  ]) {
    assert.ok(css.includes(selector), `Expected ${selector} in app/globals.css`);
  }
});
