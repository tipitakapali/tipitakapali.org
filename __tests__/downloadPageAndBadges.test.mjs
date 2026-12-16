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
const iconProxy = new Proxy({}, { get: () => () => null });

const rootDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

const STORE_URLS = {
  android: 'https://play.google.com/store/apps/details?id=org.tipitakapali.android',
  ios: 'https://apps.apple.com/app/id6743404213',
  windows: 'https://apps.microsoft.com/detail/9nl71sjp2xmh',
  macos: 'https://apps.apple.com/app/id6743404213?platform=mac',
};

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
  const fn = new Function(
    'exports',
    'require',
    'module',
    '__filename',
    '__dirname',
    code
  );
  fn(mod.exports, localRequire, mod, fullPath, path.dirname(fullPath));
  return mod.exports;
}

test('All 8 light and dark store badge SVGs exist in public/ and are valid SVGs', () => {
  const badgeFiles = [
    'download-on-the-app-store.svg',
    'download-on-the-app-store-light.svg',
    'Google_Play_Store_badge_EN.svg',
    'Google_Play_Store_badge_EN_light.svg',
    'download-on-the-mac-app-store.svg',
    'download-on-the-mac-app-store-light.svg',
    'get-it-from-microsoft.svg',
    'get-it-from-microsoft-light.svg',
  ];

  for (const file of badgeFiles) {
    const full = path.join(rootDir, 'public', file);
    assert.ok(fs.existsSync(full), `Missing badge SVG: ${file}`);
    const content = fs.readFileSync(full, 'utf8');
    assert.match(content, /<svg\b[^>]*>[\s\S]*<\/svg>/i, `Invalid SVG structure in ${file}`);
  }

  const macDark = fs.readFileSync(path.join(rootDir, 'public', 'download-on-the-mac-app-store.svg'), 'utf8');
  const macLight = fs.readFileSync(path.join(rootDir, 'public', 'download-on-the-mac-app-store-light.svg'), 'utf8');
  assert.match(macDark, /Mac App Store/);
  assert.match(macLight, /Mac App Store/);

  const msDark = fs.readFileSync(path.join(rootDir, 'public', 'get-it-from-microsoft.svg'), 'utf8');
  const msLight = fs.readFileSync(path.join(rootDir, 'public', 'get-it-from-microsoft-light.svg'), 'utf8');
  assert.match(msDark, /Microsoft/);
  assert.match(msLight, /Microsoft/);
});

test('public/download.html is semantic, accessible, dark-mode-ready, and includes all 4 store URLs + 8 badges', () => {
  const html = fs.readFileSync(path.join(rootDir, 'public', 'download.html'), 'utf8');

  assert.match(html, /<meta\s+name="color-scheme"\s+content="light dark"/i);
  assert.match(html, /<link\s+rel="canonical"\s+href="https:\/\/tipitakapali\.org\/download"/i);
  const descMatch = html.match(/<meta\s+name="description"\s+content="([^"]+)"/i);
  assert.ok(descMatch, 'Missing meta description in download.html');
  const decodedDesc = descMatch[1].replace(/&amp;/g, '&');
  assert.ok(decodedDesc.length <= 160, `download.html meta description too long: ${decodedDesc.length}`);

  // Semantic landmarks & accessibility
  assert.match(html, /<header\b[^>]*>/);
  assert.match(html, /<nav\b[^>]*aria-label="Primary"/);
  assert.match(html, /<main\s+id="main-content"/);
  assert.match(html, /<footer\b[^>]*>/);
  const h1Matches = html.match(/<h1\b/g) || [];
  assert.equal(h1Matches.length, 1, 'download.html must have exactly one <h1>');
  assert.match(html, /:focus-visible/);

  // Exact 4 live store URLs and all 8 badge files
  for (const [platform, url] of Object.entries(STORE_URLS)) {
    assert.ok(html.includes(url), `download.html missing ${platform} store URL: ${url}`);
  }
  for (const badge of [
    '/Google_Play_Store_badge_EN.svg',
    '/Google_Play_Store_badge_EN_light.svg',
    '/download-on-the-app-store.svg',
    '/download-on-the-app-store-light.svg',
    '/get-it-from-microsoft.svg',
    '/get-it-from-microsoft-light.svg',
    '/download-on-the-mac-app-store.svg',
    '/download-on-the-mac-app-store-light.svg',
  ]) {
    assert.ok(html.includes(badge), `download.html missing badge reference: ${badge}`);
  }
});

test('/download routing in next.config.js, _redirects, and Cloudflare export script', () => {
  const nextConfig = fs.readFileSync(path.join(rootDir, 'next.config.js'), 'utf8');
  assert.match(nextConfig, /source:\s*['"]\/download['"]\s*,\s*\n\s*destination:\s*['"]\/download\.html['"]/);

  // Cloudflare Pages natively serves <page>.html at /<page> and 308-redirects <page>.html -> /<page>.
  // Having "/download /download.html 200" (or /info.html, /pali-script-converter.html) in _redirects causes ERR_TOO_MANY_REDIRECTS.
  const html200Re = /^\/\S+\s+\/(?!index\.html\b)\S+\.html\s+200\b/m;
  const redirects = fs.readFileSync(path.join(rootDir, 'public', '_redirects'), 'utf8');
  assert.doesNotMatch(redirects, html200Re, 'public/_redirects must not contain .html 200 rules that loop on Cloudflare Pages');

  const staticRedirectsPath = path.join(rootDir, 'next_tipitakapali.org', '_redirects');
  if (fs.existsSync(staticRedirectsPath)) {
    const staticRedirects = fs.readFileSync(staticRedirectsPath, 'utf8');
    assert.doesNotMatch(staticRedirects, html200Re, 'next_tipitakapali.org/_redirects must not contain .html 200 rules');
  }

  const exporter = fs.readFileSync(path.join(rootDir, 'export_static_cloudflare.py'), 'utf8');
  assert.doesNotMatch(exporter, html200Re, 'export_static_cloudflare.py must not emit .html 200 rules in _redirects');
  assert.match(exporter, /\['\/download',\s*'download\.md'\]/);
});

test('Markdown for Agents renders /download and /download.html in both ssrMarkdown.js and markdownEngine.js', async () => {
  const transliterateMod = compileModule('services/transliterate.js', {});
  const canonDirectoryMod = compileModule('services/canonDirectory.js', {});
  const seoMod = compileModule('services/seoMetadata.js', {
    './transliterate.js': transliterateMod,
    './canonDirectory.js': canonDirectoryMod,
  });
  const ssrCatMod = compileModule('services/ssrCatalog.js', {
    './transliterate.js': transliterateMod,
    './seoMetadata.js': seoMod,
  });
  const ssrContentMod = await import(path.join(rootDir, 'services', 'ssrContent.js'));
  const ssrMd = compileModule('services/ssrMarkdown.js', {
    './transliterate.js': transliterateMod,
    './seoMetadata.js': seoMod,
    './ssrCatalog.js': ssrCatMod,
    './ssrContent.js': ssrContentMod,
  });

  for (const route of ['/download', '/download.html']) {
    const res = await ssrMd.renderMarkdownForPath(route);
    assert.equal(res.status, 200);
    assert.equal(res.canonicalUrl, 'https://tipitakapali.org/download');
    for (const url of Object.values(STORE_URLS)) {
      assert.ok(res.markdown.includes(url), `ssrMarkdown ${route} missing ${url}`);
    }
  }

  const { createMarkdownEngine } = require(path.join(rootDir, 'server_api', 'markdownEngine.js'));
  const engine = createMarkdownEngine({
    cstCatalog: {},
    stmtGetChapters: { all: () => [] },
    stmtGetChapterHtml: { get: () => null },
    hasChapterHtmlZ: false,
    decodeTextOrZlib: (s) => s,
    translationEngine: null,
  });

  for (const route of ['/download', '/download.html']) {
    const res = engine.renderPath(route);
    assert.equal(res.status, 200);
    assert.equal(res.canonicalUrl, 'https://tipitakapali.org/download');
    for (const url of Object.values(STORE_URLS)) {
      assert.ok(res.markdown.includes(url), `markdownEngine ${route} missing ${url}`);
    }
  }
});

test('Offline bundle assets/web.zip excludes download.html and competing store assets/links', () => {
  const zipPath = path.join(rootDir, 'tipitakapali_org_app', 'assets', 'web.zip');
  assert.ok(fs.existsSync(zipPath), 'Missing tipitakapali_org_app/assets/web.zip');

  const listing = execFileSync('python3', [
    '-c',
    `import zipfile, sys
zf = zipfile.ZipFile(sys.argv[1])
print('\\n'.join(zf.namelist()))
info = zf.read('info.html').decode('utf-8')
for bad in ('play.google.com', 'apps.apple.com', 'apps.microsoft.com', 'Mac App Store', 'Google Play', 'Microsoft Store', 'github.com/tipitakapali/tipitakapali.org/releases'):
    assert bad not in info, f'Unexpected {bad} in offline info.html'
`,
    zipPath,
  ], { encoding: 'utf8' });

  const entries = new Set(listing.trim().split('\n'));
  assert.ok(!entries.has('download.html'), 'web.zip must not bundle download.html');
  assert.ok(!entries.has('download.md'), 'web.zip must not bundle download.md');
  assert.ok(!entries.has('Google_Play_Store_badge_EN.svg'), 'web.zip must not bundle Google Play SVG');
  assert.ok(!entries.has('Google_Play_Store_badge_EN_light.svg'), 'web.zip must not bundle Google Play light SVG');
  assert.ok(!entries.has('get-it-from-microsoft.svg'), 'web.zip must not bundle Microsoft Store SVG');
  assert.ok(!entries.has('get-it-from-microsoft-light.svg'), 'web.zip must not bundle Microsoft Store light SVG');
  assert.ok(!entries.has('download-on-the-app-store.svg'), 'web.zip must not bundle App Store SVG');
  assert.ok(!entries.has('download-on-the-app-store-light.svg'), 'web.zip must not bundle App Store light SVG');
  assert.ok(!entries.has('download-on-the-mac-app-store.svg'), 'web.zip must not bundle Mac App Store SVG');
  assert.ok(!entries.has('download-on-the-mac-app-store-light.svg'), 'web.zip must not bundle Mac App Store light SVG');
  assert.ok(!entries.has('download-for-desktop.svg'), 'web.zip must not bundle Desktop SVG');
  assert.ok(!entries.has('download-for-desktop-light.svg'), 'web.zip must not bundle Desktop light SVG');
});

test('HelpGuideContent hides all store badges and /download links in offline mode while keeping them on web', () => {
  const prev = process.env.NEXT_PUBLIC_OFFLINE_APP;
  const renderHelp = (offlineVal) => {
    process.env.NEXT_PUBLIC_OFFLINE_APP = offlineVal;
    const mod = compileModule('components/Help/HelpGuideContent.jsx', {
      react: React,
      'lucide-react': iconProxy,
    });
    return renderToStaticMarkup(React.createElement(mod.default, { showTabBar: false }));
  };

  try {
    const offlineHtml = renderHelp('true');
    for (const forbidden of [
      'apps.apple.com',
      'play.google.com',
      'apps.microsoft.com',
      'Mac App Store',
      'App Store',
      'Google Play',
      'Microsoft Store',
      'href="/download"',
    ]) {
      assert.equal(offlineHtml.includes(forbidden), false, `Offline Help must not include ${forbidden}`);
    }
    assert.ok(offlineHtml.includes('https://tipitakapali.org'), 'Offline Help should keep tipitakapali.org web link');

    const webHtml = renderHelp('');
    for (const url of Object.values(STORE_URLS)) {
      assert.ok(webHtml.includes(url), `Web Help missing ${url}`);
    }
    assert.ok(webHtml.includes('href="/download"'), 'Web Help should include /download link');
  } finally {
    if (prev === undefined) delete process.env.NEXT_PUBLIC_OFFLINE_APP;
    else process.env.NEXT_PUBLIC_OFFLINE_APP = prev;
  }
});
