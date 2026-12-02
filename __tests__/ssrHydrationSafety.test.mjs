import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { transform } = require('sucrase');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const rootDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function compileModule(relPath, stubs = {}) {
  const fullPath = path.resolve(path.dirname(new URL(import.meta.url).pathname), relPath);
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

const noop = () => {};

test('TabProvider exposes isTreePinned=false on initial render even when localStorage has tipitaka_tree_pinned_v1=true', () => {
  const origWindow = globalThis.window;
  const origLocalStorage = globalThis.localStorage;

  try {
    globalThis.window = { innerWidth: 1440 };
    globalThis.localStorage = {
      getItem: (key) => (key === 'tipitaka_tree_pinned_v1' ? 'true' : null),
      setItem: noop,
      removeItem: noop,
    };

    const tabMod = compileModule('../context/TabContext.jsx', {
      react: React,
      '../services/api': {
        fetchBook: async () => null,
        fetchChapter: async () => null,
        fetchChapterBundle: async () => null,
        isLocalDynamicHost: () => false,
        fetchMat: async () => null,
        fetchMatJump: async () => null,
        lookupBookInfo: () => null,
        fetchBookTocOnly: async () => null,
      },
      '../services/transliterate': { splitScriptCode: (code) => ({ prefix: null, bookCode: code }) },
      './ThemeSettingsContext': {
        useThemeSettings: () => ({ settings: { paliScript: 'roman', translations: { pali: true } }, updateSetting: noop }),
      },
    });

    // readStoredTreePinned() should still report true for post-hydration restoration
    assert.equal(tabMod.readStoredTreePinned(), true);

    const { TabProvider, useTabs } = tabMod;
    function Probe() {
      const { isTreePinned } = useTabs();
      return React.createElement('div', { 'data-tree-pinned': String(isTreePinned) }, String(isTreePinned));
    }

    const html = renderToStaticMarkup(
      React.createElement(TabProvider, null, React.createElement(Probe))
    );
    assert.match(html, /data-tree-pinned="false"/);
  } finally {
    globalThis.window = origWindow;
    globalThis.localStorage = origLocalStorage;
  }
});

test('TtsProvider exposes isSupported=false on initial render even when speechSynthesis is available in window', () => {
  const origWindow = globalThis.window;
  const origUtterance = globalThis.SpeechSynthesisUtterance;

  try {
    globalThis.window = { speechSynthesis: { getVoices: () => [] } };
    globalThis.SpeechSynthesisUtterance = function SpeechSynthesisUtterance() {};

    const ttsMod = compileModule('../context/TtsContext.jsx', {
      react: React,
      './TabContext': {
        useTabs: () => ({ activeTab: null, activeBookCode: null, openBook: noop, loadChapter: noop }),
      },
      './ThemeSettingsContext': {
        useThemeSettings: () => ({ settings: { translations: { pali: true } }, openLanguageMenu: noop }),
      },
      '../services/tts': {
        isTtsSupported: () =>
          typeof globalThis.window !== 'undefined' &&
          'speechSynthesis' in globalThis.window &&
          typeof globalThis.SpeechSynthesisUtterance !== 'undefined',
        isAndroidChrome: () => false,
        ensureTtsVoices: async () => [],
        getEnabledTtsLangIds: () => [],
        detectViewportTopPara: () => null,
        buildTtsQueueFromDom: () => [],
        getTtsVoices: () => [],
        pickVoiceForLang: () => null,
        TTS_LANG_ID_TO_CODE: {},
        TTS_LANG_ID_TO_BCP47: {},
        TTS_LANG_LABEL: {},
      },
    });

    const { TtsProvider, useTts } = ttsMod;
    function Probe() {
      const { isSupported } = useTts();
      return React.createElement('div', { 'data-tts-supported': String(isSupported) }, String(isSupported));
    }

    const html = renderToStaticMarkup(
      React.createElement(TtsProvider, null, React.createElement(Probe))
    );
    assert.match(html, /data-tts-supported="false"/);
  } finally {
    globalThis.window = origWindow;
    globalThis.SpeechSynthesisUtterance = origUtterance;
  }
});

test('SSR-hydrated contexts and components do not read browser-only globals in initial render or useState initializers', () => {
  const tabSrc = fs.readFileSync(path.join(rootDir, 'context/TabContext.jsx'), 'utf8');
  assert.doesNotMatch(tabSrc, /useState\(\s*\(\)\s*=>\s*readStoredTreePinned\(\)/);
  assert.match(tabSrc, /const \[isTreePinned, setIsTreePinnedState\] = useState\(false\);/);
  assert.match(tabSrc, /const storedPinned = readStoredTreePinned\(\);/);

  const ttsSrc = fs.readFileSync(path.join(rootDir, 'context/TtsContext.jsx'), 'utf8');
  assert.doesNotMatch(ttsSrc, /isSupported:\s*isTtsSupported\(\)/);
  assert.match(ttsSrc, /const \[isSupported, setIsSupported\] = useState\(false\);/);
  assert.match(ttsSrc, /setIsSupported\(isTtsSupported\(\)\);/);

  const dictSrc = fs.readFileSync(path.join(rootDir, 'context/DictionaryContext.jsx'), 'utf8');
  assert.match(dictSrc, /const \[isMobileScreen, setIsMobileScreen\] = useState\(false\);/);
  assert.doesNotMatch(dictSrc, /useState\(\(\)\s*=>\s*\{[\s\S]*?window\.innerWidth/);

  const pageSrc = fs.readFileSync(path.join(rootDir, 'app/page.js'), 'utf8');
  assert.match(pageSrc, /const \[viewportWidth, setViewportWidth\] = useState\(1200\);/);
  assert.doesNotMatch(pageSrc, /useState\(\(\)\s*=>[\s\S]*?window\.innerWidth/);

  const tabsBarSrc = fs.readFileSync(path.join(rootDir, 'components/BookTabsBar.jsx'), 'utf8');
  assert.match(tabsBarSrc, /const \[viewportWidth, setViewportWidth\] = useState\(1280\);/);
  assert.doesNotMatch(tabsBarSrc, /useState\(\(\)\s*=>[\s\S]*?window\.innerWidth/);

  const readerSrc = fs.readFileSync(path.join(rootDir, 'components/Reader/ReaderView.jsx'), 'utf8');
  assert.match(readerSrc, /const \[viewportWidth, setViewportWidth\] = useState\(1280\);/);

  const searchSrc = fs.readFileSync(path.join(rootDir, 'components/Search/SearchModal.jsx'), 'utf8');
  assert.match(searchSrc, /const \[selectedDb, setSelectedDb\] = useState\('fts_tipitaka\.db'\);/);
  assert.doesNotMatch(searchSrc, /const \[selectedDb, setSelectedDb\] = useState\(\(\)\s*=>/);
});
