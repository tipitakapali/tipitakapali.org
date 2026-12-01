import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { transform } = require('sucrase');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const rootDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function compileModule(relPath, stubs = {}) {
  const fullPath = path.resolve(rootDir, relPath);
  const src = fs.readFileSync(fullPath, 'utf8');
  const { code } = transform(src, {
    transforms: ['jsx', 'imports'],
    filePath: fullPath,
  });

  const mod = { exports: {} };
  const localRequire = (specifier) => {
    if (Object.prototype.hasOwnProperty.call(stubs, specifier)) {
      return stubs[specifier];
    }
    return require(specifier);
  };
  const fn = new Function('exports', 'require', 'module', '__filename', '__dirname', code);
  fn(mod.exports, localRequire, mod, fullPath, path.dirname(fullPath));
  return mod.exports;
}

const catalog = JSON.parse(fs.readFileSync(path.join(rootDir, 'server_api', 'cst_books_catalog.json'), 'utf8'));
const chapters = JSON.parse(fs.readFileSync(path.join(rootDir, 'server_api', 'chapters_catalog.json'), 'utf8'));
const chapMap = new Map();
for (const ch of chapters) {
  if (!chapMap.has(ch.book_code)) chapMap.set(ch.book_code, []);
  chapMap.get(ch.book_code).push(ch);
}

const transliterate = compileModule('services/transliterate.js');
const canonDir = compileModule('services/canonDirectory.js');
const seoMod = compileModule('services/seoMetadata.js', {
  './transliterate.js': transliterate,
  './canonDirectory.js': canonDir,
});

test('POPULAR_BOOKS, BOOK_SEARCH_NAMES, and all 23 LOCALIZED_CANON_HUBS match catalog & SEO bounds', () => {
  assert.equal(canonDir.POPULAR_BOOKS.length, 16);
  for (const item of canonDir.POPULAR_BOOKS) {
    assert.ok(catalog[item.code], `Missing catalog book for POPULAR_BOOKS: ${item.code}`);
  }
  for (const code of Object.keys(canonDir.BOOK_SEARCH_NAMES)) {
    assert.ok(catalog[code], `Missing catalog book for BOOK_SEARCH_NAMES: ${code}`);
  }

  const seenTitles = new Set();
  const seenDescs = new Set();
  const mainHub = canonDir.getCanonHubCopy(null);
  assert.ok(
    mainHub.title.length >= 42 && mainHub.title.length <= 63,
    `Main /canon title out of optimal SERP bounds (${mainHub.title.length}): ${mainHub.title}`
  );
  assert.equal(seoMod.TRANSLATION_LANGS.length, 23);
  for (const lang of seoMod.TRANSLATION_LANGS) {
    const hub = canonDir.LOCALIZED_CANON_HUBS[lang.code];
    assert.ok(hub, `Missing LOCALIZED_CANON_HUBS entry for ${lang.code}`);
    assert.ok(
      hub.title.length >= 42 && hub.title.length <= 63,
      `Out-of-bounds hub title (${hub.title.length}) for ${lang.code}: ${hub.title}`
    );
    assert.ok(
      hub.description.length >= 110 && hub.description.length <= 160,
      `Bad hub desc len (${hub.description.length}) for ${lang.code}: ${hub.description}`
    );
    assert.ok(!seenTitles.has(hub.title), `Duplicate hub title for ${lang.code}`);
    assert.ok(!seenDescs.has(hub.description), `Duplicate hub desc for ${lang.code}`);
    seenTitles.add(hub.title);
    seenDescs.add(hub.description);
  }
});

test('SearchAction is completely removed from layout.js and public/site.jsonld', () => {
  const layoutSrc = fs.readFileSync(path.join(rootDir, 'app', 'layout.js'), 'utf8');
  assert.ok(!layoutSrc.includes('SearchAction'), 'app/layout.js must not emit SearchAction JSON-LD');

  const siteJsonLd = fs.readFileSync(path.join(rootDir, 'public', 'site.jsonld'), 'utf8');
  assert.ok(!siteJsonLd.includes('SearchAction'), 'public/site.jsonld must not emit SearchAction JSON-LD');
});

test('WelcomeView renders crawlable /canon, /book/*, and /canon/{lang} links on web and hides them in offline app', () => {
  const iconStub = new Proxy(
    {},
    {
      get: (_target, prop) => {
        if (prop === '__esModule') return true;
        return () => null;
      },
    }
  );
  const WelcomeView = compileModule('components/Reader/WelcomeView.jsx', {
    react: React,
    'lucide-react': iconStub,
    '../../context/TabContext': {
      useTabs: () => ({
        recentHistory: [],
        setIsHistoryOpen: () => {},
        setIsSidebarOpen: () => {},
        openBook: () => {},
        openAiChatTab: () => {},
        openSearchModal: () => {},
        isSidebarOpen: false,
        setIsHeaderVisible: () => {},
      }),
    },
    '../../context/DictionaryContext': {
      useDictionary: () => ({ openDictionary: () => {} }),
    },
    '../../context/ThemeSettingsContext': {
      useThemeSettings: () => ({ settings: { theme: 'classic', paliScript: 'roman' }, openLanguageMenu: () => {} }),
    },
    '../../services/transliterate': transliterate,
    '../../services/canonDirectory': canonDir,
    '../../services/seoMetadata': seoMod,
    '../LanguageMenu': { AVAILABLE_TRANSLATION_COUNT: 23 },
  }).default;

  const prevOffline = process.env.NEXT_PUBLIC_OFFLINE_APP;
  try {
    delete process.env.NEXT_PUBLIC_OFFLINE_APP;
    const webHtml = renderToStaticMarkup(React.createElement(WelcomeView));
    assert.match(webHtml, /<div class="welcome-hero">/);
    assert.match(webHtml, /href="\/canon"/);
    assert.match(webHtml, /href="\/book\/s0502m\.mul"/);
    assert.match(webHtml, /href="\/canon\/vi"/);

    const cssSrc = fs.readFileSync(path.join(rootDir, 'app', 'globals.css'), 'utf8');
    assert.match(cssSrc, /\.welcome-hero\s*\{[^}]*min-height:\s*calc\(100dvh\s*-\s*var\(--header-height/s);

    process.env.NEXT_PUBLIC_OFFLINE_APP = 'true';
    const offlineHtml = renderToStaticMarkup(React.createElement(WelcomeView));
    assert.ok(!offlineHtml.includes('href="/canon"'), 'Offline app must hide web SEO Canon directory links');
    assert.ok(!offlineHtml.includes('href="/book/s0502m.mul"'), 'Offline app must hide web book links');
  } finally {
    if (prevOffline === undefined) {
      delete process.env.NEXT_PUBLIC_OFFLINE_APP;
    } else {
      process.env.NEXT_PUBLIC_OFFLINE_APP = prevOffline;
    }
  }
});

test('CanonDirectoryView renders semantic HTML for /canon (217 books), /canon/vi, and partial /canon/lo', async () => {
  const CanonDirectoryView = compileModule('components/CanonDirectoryView.jsx', {
    react: React,
    '../services/canonDirectory.js': canonDir,
    '../services/seoMetadata.js': seoMod,
  }).default;

  const { getTranslatedBookCodes } = await import(path.join(rootDir, 'services', 'ssrContent.js'));
  const books = Object.entries(catalog)
    .map(([code, entry]) => ({ ...entry, code }))
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));

  const mainHtml = renderToStaticMarkup(
    React.createElement(CanonDirectoryView, {
      books,
      chaptersByBook: chapMap,
      langMeta: null,
    })
  );
  assert.equal((mainHtml.match(/<h1\b/g) || []).length, 1);
  assert.match(mainHtml, /href="\/book\/s0502m\.mul"/);
  assert.match(mainHtml, /href="\/book\/e0101n\.mul"/);
  assert.match(mainHtml, /Frequently Asked Questions/);

  const viHtml = renderToStaticMarkup(
    React.createElement(CanonDirectoryView, {
      books,
      chaptersByBook: chapMap,
      langMeta: seoMod.getTranslationLangMeta('vi'),
      translatedBookCodes: await getTranslatedBookCodes('vi'),
    })
  );
  assert.equal((viHtml.match(/<h1\b/g) || []).length, 1);
  assert.match(viHtml, /Tam Tạng Kinh Điển Pāḷi/);
  assert.match(viHtml, /Kinh Pháp Cú/);
  assert.match(viHtml, /href="\/translation\/vi\/s0502m\.mul"/);

  const loCodes = await getTranslatedBookCodes('lo');
  assert.ok(loCodes instanceof Set && loCodes.size === 62, `Expected 62 Lao books, got ${loCodes?.size}`);
  const loHtml = renderToStaticMarkup(
    React.createElement(CanonDirectoryView, {
      books,
      chaptersByBook: chapMap,
      langMeta: seoMod.getTranslationLangMeta('lo'),
      translatedBookCodes: loCodes,
    })
  );
  assert.match(loHtml, /62 Books/);
  assert.ok(!loHtml.includes('/translation/lo/s0101a.att'), 'Partial Lao hub must not list untranslated books');
});

test('getSsrChapterContent serves real Pali during web static export (STATIC_EXPORT=true) and skips only for NEXT_PUBLIC_OFFLINE_APP=true', async () => {
  const res = execFileSync(
    'node',
    [
      '--input-type=module',
      '-e',
      `
      import assert from 'node:assert/strict';
      import { getSsrChapterContent } from './services/ssrContent.js';
      const content = await getSsrChapterContent({ bookCode: 's0502m.mul', chapterIndex: 0 });
      assert.ok(content && content.paragraphs.length > 5, 'Web static export must include real Pali paragraphs');
      const text = content.paragraphs.map(p => p.pali).join(' ');
      assert.match(text, /Manopubbaṅgamā dhammā|Namo tassa/i);
      `,
    ],
    {
      cwd: rootDir,
      env: { ...process.env, NEXT_EXPORT: 'true', STATIC_EXPORT: 'true' },
      encoding: 'utf8',
    }
  );
  assert.equal(typeof res, 'string');

  execFileSync(
    'node',
    [
      '--input-type=module',
      '-e',
      `
      import assert from 'node:assert/strict';
      import { getSsrChapterContent } from './services/ssrContent.js';
      const content = await getSsrChapterContent({ bookCode: 's0502m.mul', chapterIndex: 0 });
      assert.equal(content, null, 'Offline app build must skip SSR SQLite reading');
      `,
    ],
    {
      cwd: rootDir,
      env: { ...process.env, NEXT_EXPORT: 'true', STATIC_EXPORT: 'true', NEXT_PUBLIC_OFFLINE_APP: 'true' },
      encoding: 'utf8',
    }
  );
});

test('verify_sitemap_canonicals.py passes syntax/--help and generate_seo_ai_metadata --static-only emits 247 truthful URLs', () => {
  const helpOut = execFileSync('python3', [path.join(rootDir, 'scripts', 'verify_sitemap_canonicals.py'), '--help'], {
    encoding: 'utf8',
  });
  assert.match(helpOut, /Verify TipitakaPali\.org sitemap URLs/);

  const staticCheck = execFileSync(
    'python3',
    [
      '-c',
      `
import json, sqlite3, re
from generate_seo_ai_metadata import find_paths, generate_all_sitemaps
p = find_paths()
conn = sqlite3.connect(str(p['db_path']))
conn.row_factory = sqlite3.Row
books = [dict(r) for r in conn.execute("SELECT code, title, nikaya, category, chapter_count FROM books ORDER BY id")]
chapters = [dict(r) for r in conn.execute("SELECT book_code, chapter_index, title FROM chapters ORDER BY book_code, chapter_index")]
conn.close()
sm = generate_all_sitemaps(books, chapters, 'https://tipitakapali.org', db_dir=p['db_dir'], static_only=True)
assert set(sm.keys()) == {'sitemap.xml', 'sitemap-main.xml'}
locs = re.findall(r'<loc>([^<]+)</loc>', sm['sitemap-main.xml'])
assert len(locs) == 247, f'Expected 247 static-only URLs, got {len(locs)}'
assert 'https://tipitakapali.org/canon' in locs
assert 'https://tipitakapali.org/canon/vi' in locs
print('OK', len(locs))
      `,
    ],
    { cwd: rootDir, encoding: 'utf8' }
  );
  assert.match(staticCheck, /OK 247/);
});

test('SsrBookArticle renders Connected Canonical Layers (Mula/Atthakatha/Tika) and falls back safely for partial translations', () => {
  const SsrBookArticle = compileModule('components/SsrBookArticle.jsx', {
    react: React,
    '../services/transliterate.js': transliterate,
    '../services/seoMetadata.js': seoMod,
  }).default;

  const dhpCode = 's0502m.mul';
  const dhpEntry = catalog[dhpCode];
  assert.ok(dhpEntry?.mat?.attha_code === 's0502a.att', 'Expected Dhammapada mat.attha_code to be s0502a.att');

  const romanSeo = seoMod.buildBookSeoMetadata(dhpCode, dhpEntry, chapMap.get(dhpCode) || []);
  const romanHtml = renderToStaticMarkup(
    React.createElement(SsrBookArticle, {
      bookCode: dhpCode,
      entry: dhpEntry,
      chaptersForBook: chapMap.get(dhpCode) || [],
      seo: romanSeo,
    })
  );
  assert.match(romanHtml, /Connected Canonical Layers/);
  assert.match(romanHtml, /href="\/book\/s0502a\.att"/);

  const viSeo = seoMod.buildBookSeoMetadata(dhpCode, dhpEntry, chapMap.get(dhpCode) || [], {
    translationLang: 'vi',
  });
  const viHtml = renderToStaticMarkup(
    React.createElement(SsrBookArticle, {
      bookCode: dhpCode,
      entry: dhpEntry,
      chaptersForBook: chapMap.get(dhpCode) || [],
      seo: viSeo,
      translatedBookCodes: new Set([dhpCode, 's0502a.att']),
    })
  );
  assert.match(viHtml, /href="\/translation\/vi\/s0502a\.att"/);

  const loSeo = seoMod.buildBookSeoMetadata(dhpCode, dhpEntry, chapMap.get(dhpCode) || [], {
    translationLang: 'lo',
  });
  const loHtml = renderToStaticMarkup(
    React.createElement(SsrBookArticle, {
      bookCode: dhpCode,
      entry: dhpEntry,
      chaptersForBook: chapMap.get(dhpCode) || [],
      seo: loSeo,
      translatedBookCodes: new Set([dhpCode]), // s0502a.att absent from partial Lao DB
    })
  );
  assert.match(loHtml, /href="\/book\/s0502a\.att"/);
  assert.ok(!loHtml.includes('href="/translation/lo/s0502a.att"'), 'Must not link to untranslated noindex sibling book');
});

test('VPS SSR Option 1 config: next.config.js, ecosystem.vps.config.js, and shell deploy scripts are valid', () => {
  const layoutSrc = fs.readFileSync(path.join(rootDir, 'app', 'layout.js'), 'utf8');
  assert.match(layoutSrc, /locale:\s*'en_US'/);
  assert.match(layoutSrc, /alternateLocales:\s*\['pi_IN',/);

  const ssrCheck = execFileSync(
    'node',
    [
      '-e',
      `
      const assert = require('node:assert/strict');
      delete process.env.NEXT_EXPORT;
      delete process.env.STATIC_EXPORT;
      const cfg = require('./next.config.js');
      assert.equal(cfg.output, 'standalone');
      assert.equal(cfg.env.NEXT_PUBLIC_PREFER_VPS_API, 'true');
      const eco = require('./ecosystem.vps.config.js');
      assert.equal(eco.apps.length, 2);
      assert.equal(eco.apps[0].name, 'api.tipitakapali.org');
      assert.equal(eco.apps[1].name, 'web.tipitakapali.org');
      `,
    ],
    { cwd: rootDir, encoding: 'utf8' }
  );
  assert.equal(typeof ssrCheck, 'string');

  const exportCheck = execFileSync(
    'node',
    [
      '-e',
      `
      const assert = require('node:assert/strict');
      process.env.STATIC_EXPORT = 'true';
      const cfg = require('./next.config.js');
      assert.equal(cfg.output, 'export');
      assert.equal(cfg.env.NEXT_PUBLIC_PREFER_VPS_API, undefined);
      `,
    ],
    { cwd: rootDir, encoding: 'utf8' }
  );
  assert.equal(typeof exportCheck, 'string');

  execFileSync('bash', ['-n', path.join(rootDir, 'scripts', 'setup_vps_web_nginx.sh')]);
  execFileSync('bash', ['-n', path.join(rootDir, 'scripts', 'deploy_vps_ssr.sh')]);

  const proxySrc = fs.readFileSync(path.join(rootDir, 'proxy.js'), 'utf8');
  assert.match(proxySrc, /pathname === '\/mula' \|\| pathname === '\/mula\.html'/);
  assert.match(proxySrc, /pathname\.startsWith\('\/chapter\/'\)/);
});
