'use client';

import React, { useState } from 'react';
import { Search, BookSearch, PanelLeft, History, Sparkles, Languages, Info, ArrowRightLeft, Download } from 'lucide-react';
import { useTabs } from '../../context/TabContext';
import { useDictionary } from '../../context/DictionaryContext';
import { useThemeSettings } from '../../context/ThemeSettingsContext';
import { convertPaliScript } from '../../services/transliterate';
import { typeVelthuis } from '../../services/transliterate';
import { POPULAR_BOOKS } from '../../services/canonDirectory';
import { TRANSLATION_LANGS } from '../../services/seoMetadata';
import { AVAILABLE_TRANSLATION_COUNT } from '../LanguageMenu';

export default function WelcomeView() {
  const { recentHistory, setIsHistoryOpen, setIsSidebarOpen, openBook, openAiChatTab } = useTabs();
  const { settings, openLanguageMenu } = useThemeSettings();
  const { openDictionary } = useDictionary();
  const [dictQuery, setDictQuery] = useState('');

  const { openSearchModal, isSidebarOpen, setIsHeaderVisible } = useTabs();

  // Light variants for light/sepia to avoid harsh black on light UI
  const isLightBadge = settings?.theme === 'classic' || settings?.theme === 'white' || settings?.theme === 'sepia';
  const isOfflineApp = process.env.NEXT_PUBLIC_OFFLINE_APP === 'true';
  // Temporarily hidden while unified macOS build is in App Store review; flip to true once approved
  const showMacAppStore = false;
  const appStoreSrc = isLightBadge ? '/download-on-the-app-store-light.svg' : '/download-on-the-app-store.svg';
  const playStoreSrc = isLightBadge ? '/Google_Play_Store_badge_EN_light.svg' : '/Google_Play_Store_badge_EN.svg';
  const macAppStoreSrc = isLightBadge ? '/download-on-the-mac-app-store-light.svg' : '/download-on-the-mac-app-store.svg';
  const microsoftStoreSrc = isLightBadge ? '/get-it-from-microsoft-light.svg' : '/get-it-from-microsoft.svg';

  const handleOpenTree = () => {
    setIsSidebarOpen(true);
    setIsHeaderVisible(true);
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      try {
        window.dispatchEvent(new CustomEvent('tipitaka:show-bars'));
      } catch (_) {}
    }
  };

  const handleDictSearch = (e) => {
    if (e) e.preventDefault();
    const q = dictQuery.trim();
    if (!q) return;
    openDictionary(q);
    setDictQuery('');
  };

  const handleDictKeyDown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleDictSearch();
    }
  };

  return (
    <div className="welcome-view">
      <div className="welcome-hero">
      <img
        src="/tipitakapali_org_logo.svg"
        alt="TipiṭakaPali.org"
        className="welcome-icon w-16 h-16 rounded-2xl object-contain bg-white shadow-md border border-[var(--border-color)] p-1.5 mb-3"
        width={64}
        height={64}
        loading="eager"
        decoding="async"
      />
      <h1 className="welcome-title">{convertPaliScript('Chaṭṭha Saṅgāyana Tipiṭaka', settings?.paliScript)}</h1>
      <p className="welcome-desc">
        Explore the complete canonical Pāḷi scriptures. Select any book from the
        navigation tree on the left, open multiple books in tabs, or search across 520,000+
        paragraphs.
      </p>

      {/* Full-text Search — above category cards */}
      <div className="w-full mb-5">
        <div
          onClick={() => openSearchModal('')}
          className="group relative w-full cursor-pointer"
        >
          <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] group-hover:text-[var(--accent)] transition" />
          <input
            type="text"
            readOnly
            placeholder="Full-text search — search across the entire Tipiṭaka"
            onFocus={(e) => {
              e.target.blur();
              openSearchModal('');
            }}
            className="w-full bg-[var(--bg-card)] border border-[var(--border-color)] group-hover:border-[var(--accent)] rounded-xl py-3 pl-10 pr-4 text-base sm:text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] cursor-pointer outline-none transition shadow-sm group-hover:shadow-md"
          />
        </div>
      </div>

      {/* Category Cards — compact 2-line cards */}
      <div className="category-grid">
        {/* 1. Open Tipitaka Tree */}
        <button
          data-sidebar-trigger="true"
          onClick={handleOpenTree}
          className="category-card group relative text-left !p-3 flex items-center gap-3 hover:border-[var(--accent)] hover:shadow-md !min-h-0"
        >
          <div className="w-8 h-8 rounded-lg bg-[var(--accent-light)] border border-[var(--accent-border)] flex items-center justify-center text-[var(--accent)] group-hover:scale-105 transition shrink-0">
            <PanelLeft size={16} />
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="!mb-0 !text-[13px] !leading-tight !text-[var(--text-primary)] group-hover:!text-[var(--accent)] transition truncate">
              Open Tipiṭaka Tree
            </h3>
            <p className="!text-[11px] !leading-tight !truncate">217 books • Piṭaka • Nikāya</p>
          </div>
        </button>

        {/* 2. Recent opened books */}
        <button
          onClick={() => setIsHistoryOpen(true)}
          className="category-card group relative text-left !p-3 flex items-center gap-3 hover:border-[var(--accent)] hover:shadow-md !min-h-0"
        >
          {recentHistory.length > 0 && (
            <span className="absolute -top-1.5 -right-1.5 min-w-[20px] h-5 px-1.5 rounded-full bg-red-500 text-white text-[11px] font-bold flex items-center justify-center shadow-md border-2 border-[var(--bg-primary)]">
              {recentHistory.length > 99 ? '99+' : recentHistory.length}
            </span>
          )}
          <div className="w-8 h-8 rounded-lg bg-blue-500/10 border border-blue-500/20 flex items-center justify-center text-blue-600 dark:text-blue-400 group-hover:scale-105 transition shrink-0">
            <History size={16} />
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="!mb-0 !text-[13px] !leading-tight !text-[var(--text-primary)] group-hover:!text-blue-600 transition truncate">Recent opened books</h3>
            <p className="!text-[11px] !leading-tight !truncate">
              {recentHistory.length ? `${recentHistory.length} in history` : 'No recent books'}
            </p>
          </div>
        </button>

        {/* 3. AI Translations */}
        <button
          onClick={openLanguageMenu}
          className="category-card group relative text-left !p-3 flex items-center gap-3 hover:border-[var(--accent)] hover:shadow-md !min-h-0"
          title={`AI Translations — ${AVAILABLE_TRANSLATION_COUNT} languages available • Click to open language menu`}
          aria-label={`AI Translations (${AVAILABLE_TRANSLATION_COUNT} languages available)`}
        >
          {/* Badge showing number of currently available translation languages (excluding Pāḷi) */}
          <span className="absolute -top-1.5 -right-1.5 min-w-[20px] h-5 px-1.5 rounded-full bg-emerald-500 text-white text-[11px] font-bold flex items-center justify-center shadow-md border-2 border-[var(--bg-primary)]">
            {AVAILABLE_TRANSLATION_COUNT}
          </span>
          <div className="w-8 h-8 rounded-lg bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-600 dark:text-emerald-400 group-hover:scale-105 transition shrink-0">
            <Languages size={17} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <h3 className="!mb-0 !text-[13px] !leading-tight !text-[var(--text-primary)] group-hover:!text-emerald-600 dark:group-hover:!text-emerald-400 transition truncate">
                AI Translations
              </h3>
              <span className="text-[9px] font-bold px-1 py-0.2 rounded bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400 shrink-0">
                {AVAILABLE_TRANSLATION_COUNT} Lang
              </span>
            </div>
            <div className="flex items-center gap-1.5 mt-1 text-[11px] !leading-tight text-[var(--text-muted)] truncate">
              <span className="inline-flex items-center gap-1 shrink-0" title="English, Tiếng Việt, မြန်မာ, Deutsch">
                <span className="text-xs leading-none" title="English">🇬🇧</span>
                <span className="text-xs leading-none" title="Tiếng Việt">🇻🇳</span>
                <span className="text-xs leading-none" title="မြန်မာ">🇲🇲</span>
                <span className="text-xs leading-none" title="Deutsch">🇩🇪</span>
                <span className="text-xs leading-none opacity-80" title="සිංහල">🇱🇰</span>
                <span className="text-xs leading-none opacity-80" title="中文">🇨🇳</span>
              </span>
              <span className="text-[10px] text-[var(--text-muted)] opacity-80 truncate">
                +{AVAILABLE_TRANSLATION_COUNT - 6} more
              </span>
            </div>
          </div>
        </button>

        {/* 4. Study with Ani (AI Nissaya) */}
        <button
          onClick={() => openAiChatTab()}
          className="category-card group relative text-left !p-3 flex items-center gap-3 hover:border-[var(--accent)] hover:shadow-md !bg-gradient-to-br from-[var(--bg-card)] to-[var(--accent-light)]/40 !min-h-0"
          title="Study with Ani (AI Nissaya) — Your Tipiṭaka Study Companion"
          aria-label="Ani (AI Nissaya)"
        >
          <span className="absolute -top-1.5 -right-1.5 min-w-[20px] h-5 px-1.5 rounded-full bg-violet-500 text-white text-[11px] font-bold flex items-center justify-center shadow-md border-2 border-[var(--bg-primary)]">AI</span>
          <div className="w-8 h-8 rounded-lg bg-violet-500/10 border border-violet-500/20 flex items-center justify-center text-violet-600 dark:text-violet-400 group-hover:scale-105 transition shrink-0">
            <img src="/ani-tipitakapali-org.svg" alt="Ani" className="w-full h-full object-contain" />
          </div>
          <div className="min-w-0 flex-1 pr-6">
            <h3 className="!mb-0 !text-[13px] !leading-tight !text-[var(--text-primary)] group-hover:!text-violet-600 transition flex items-center gap-1 truncate">
              Ani (AI Nissaya) <span className="text-[9px] font-bold px-1 py-px rounded bg-violet-500/10 border border-violet-500/20 text-violet-600 dark:text-violet-400 shrink-0">Beta</span> <Sparkles size={11} className="text-violet-500 shrink-0" />
            </h3>
            <p className="!text-[11px] !leading-tight !truncate">Your Tipiṭaka Study companion</p>
          </div>
        </button>
      </div>

      {/* Dictionary input — below category cards */}
      <div className="w-full mt-5">
        <form onSubmit={handleDictSearch} className="relative group w-full">
          <BookSearch size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] group-focus-within:text-[var(--accent)] transition" />
          <input
            type="text"
            value={dictQuery}
            onChange={(e) => {
              const raw = e.target.value;
              const isDeleting = raw.length < dictQuery.length;
              let val = raw;
              if (!isDeleting) {
                const hasNonLatin = /[^\u0000-\u024F\u1E00-\u1EFF\s\d\p{P}]/u.test(raw);
                val = hasNonLatin ? raw : typeVelthuis(raw);
              }
              setDictQuery(val);
            }}
            onKeyDown={handleDictKeyDown}
            placeholder="Dictionary - multi words & 17 pāḷi scripts input accepted"
            className="w-full bg-[var(--bg-card)] border border-[var(--border-color)] focus:border-[var(--accent)] group-hover:border-[var(--border-color)] rounded-xl py-3 pl-10 pr-4 text-base sm:text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none transition shadow-sm focus:shadow-md group-hover:shadow-sm cursor-text"
          />
        </form>
      </div>
      {/* Store & App Download Links — theme-aware & web-only for App Store compliance */}
      <div className="w-full mt-7 pt-5 border-t border-[var(--border-color)]/60 flex flex-col items-center gap-2.5 select-none">
        {!isOfflineApp && (
          <>
            <p className="text-[11px] font-semibold tracking-wider uppercase text-[var(--text-muted)]">
              Get Tipiṭaka Pāḷi Offline Apps
            </p>
            <div className="welcome-badges flex flex-wrap items-center justify-center gap-2.5 sm:gap-3">
              {/* Android Google Play */}
              <a
                href="https://play.google.com/store/apps/details?id=org.tipitakapali.android"
                target="_blank"
                rel="noopener noreferrer"
                className="transition-all duration-200 hover:scale-[1.03] active:scale-95 inline-flex items-center shrink-0 bg-[var(--bg-card)] border border-[var(--border-color)] rounded-lg overflow-hidden shadow-sm hover:border-[var(--accent)] hover:shadow-md"
                title="Get it on Google Play (Android)"
              >
                <img
                  src={playStoreSrc}
                  alt="Get it on Google Play"
                  className="h-[38px] sm:h-[40px] w-auto object-contain block"
                />
              </a>

              {/* iPhone & iPad App Store */}
              <a
                href="https://apps.apple.com/app/id6743404213"
                target="_blank"
                rel="noopener noreferrer"
                className="transition-all duration-200 hover:scale-[1.03] active:scale-95 inline-flex items-center shrink-0 bg-[var(--bg-card)] border border-[var(--border-color)] rounded-lg overflow-hidden shadow-sm hover:border-[var(--accent)] hover:shadow-md"
                title="Download on the App Store (iPhone &amp; iPad)"
              >
                <img
                  src={appStoreSrc}
                  alt="Download on the App Store"
                  className="h-[38px] sm:h-[40px] w-auto object-contain block"
                />
              </a>

              {/* Windows Microsoft Store */}
              <a
                href="https://apps.microsoft.com/detail/9nl71sjp2xmh"
                target="_blank"
                rel="noopener noreferrer"
                className="transition-all duration-200 hover:scale-[1.03] active:scale-95 inline-flex items-center shrink-0 bg-[var(--bg-card)] border border-[var(--border-color)] rounded-lg overflow-hidden shadow-sm hover:border-[var(--accent)] hover:shadow-md"
                title="Get it from Microsoft Store (Windows)"
              >
                <img
                  src={microsoftStoreSrc}
                  alt="Get it from Microsoft"
                  className="h-[38px] sm:h-[40px] w-auto object-contain block"
                />
              </a>

              {/* macOS Mac App Store (temporarily hidden until App Store review completes) */}
              {showMacAppStore && (
                <a
                  href="https://apps.apple.com/app/id6743404213?platform=mac"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="transition-all duration-200 hover:scale-[1.03] active:scale-95 inline-flex items-center shrink-0 bg-[var(--bg-card)] border border-[var(--border-color)] rounded-lg overflow-hidden shadow-sm hover:border-[var(--accent)] hover:shadow-md"
                  title="Download on the Mac App Store (macOS)"
                >
                  <img
                    src={macAppStoreSrc}
                    alt="Download on the Mac App Store"
                    className="h-[38px] sm:h-[40px] w-auto object-contain block"
                  />
                </a>
              )}
            </div>
          </>
        )}

        {/* About & Standalone Tools — beneath the store badges (theme-aware accent pills) */}
        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
          {!isOfflineApp && (
            <a
              href="/download"
              target="_blank"
              rel="noopener noreferrer"
              className="group inline-flex items-center gap-1.5 rounded-full border border-[var(--border-color)] bg-[var(--bg-card)] px-3 py-1.5 text-[11px] font-semibold text-[var(--text-secondary)] shadow-sm transition-all duration-200 hover:border-[var(--accent)] hover:text-[var(--accent)] hover:shadow-md active:scale-95"
              title="Download official Tipiṭaka Pāḷi offline apps for Android, iPhone, Windows &amp; macOS"
            >
              <Download size={13} className="shrink-0 text-[var(--accent)] transition-transform duration-200 group-hover:scale-110" />
              <span>Download Apps</span>
            </a>
          )}
          <a
            href="/info"
            target="_blank"
            rel="noopener noreferrer"
            className="group inline-flex items-center gap-1.5 rounded-full border border-[var(--border-color)] bg-[var(--bg-card)] px-3 py-1.5 text-[11px] font-semibold text-[var(--text-secondary)] shadow-sm transition-all duration-200 hover:border-[var(--accent)] hover:text-[var(--accent)] hover:shadow-md active:scale-95"
            title="About TipiṭakaPali.org — features & full user guide"
          >
            <Info size={13} className="shrink-0 text-[var(--accent)] transition-transform duration-200 group-hover:scale-110" />
            <span>About & Guide</span>
          </a>
          <a
            href="/pali-script-converter"
            target="_blank"
            rel="noopener noreferrer"
            className="group inline-flex items-center gap-1.5 rounded-full border border-[var(--border-color)] bg-[var(--bg-card)] px-3 py-1.5 text-[11px] font-semibold text-[var(--text-secondary)] shadow-sm transition-all duration-200 hover:border-[var(--accent)] hover:text-[var(--accent)] hover:shadow-md active:scale-95"
            title="Pāḷi Script Converter — convert text across 17 scripts, fully offline"
          >
            <ArrowRightLeft size={13} className="shrink-0 text-[var(--accent)] transition-transform duration-200 group-hover:scale-110" />
            <span>Pāḷi Script Converter</span>
          </a>
        </div>
      </div>
      </div>

      {/* Crawlable Canon Directory & Multilingual Entry Points (web-only, below the fold) */}
      {!isOfflineApp && (
        <section
          className="welcome-canon-section w-full border-t border-[var(--border-color)]/60 text-left"
          aria-labelledby="welcome-canon-heading"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2 mb-2">
            <h2
              id="welcome-canon-heading"
              className="text-sm font-bold text-[var(--text-primary)]"
            >
              Browse the Chaṭṭha Saṅgāyana Tipiṭaka (217 Books)
            </h2>
            <a
              href="/canon"
              className="text-xs font-semibold text-[var(--accent)] hover:underline"
            >
              Full 217-book Canon index →
            </a>
          </div>
          <p className="text-xs leading-relaxed text-[var(--text-secondary)] mb-3.5">
            Read the Theravāda Pāḷi Canon across the Vinaya, Sutta, and Abhidhamma Piṭakas—root texts
            (Mūla), commentaries (Aṭṭhakathā), and sub-commentaries (Ṭīkā)—in 17 Pāḷi scripts with
            23 modern translations and the Digital Pāḷi Dictionary (DPD).
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-4">
            {POPULAR_BOOKS.map((book) => (
              <a
                key={book.code}
                href={`/book/${book.code}`}
                className="group flex items-baseline justify-between gap-2 rounded-lg border border-[var(--border-color)] bg-[var(--bg-card)] px-3 py-2 text-xs transition hover:border-[var(--accent)] hover:shadow-sm"
              >
                <span className="font-semibold text-[var(--text-primary)] group-hover:text-[var(--accent)] truncate">
                  {book.commonName}
                </span>
                <span className="text-[11px] text-[var(--text-muted)] shrink-0 truncate max-w-[46%]">
                  {book.paliName}
                </span>
              </a>
            ))}
          </div>

          <div className="pt-1">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-2">
              Read in {TRANSLATION_LANGS.length} Modern Languages
            </p>
            <nav aria-label="Tipitaka languages" className="flex flex-wrap gap-1.5">
              {TRANSLATION_LANGS.map((t) => (
                <a
                  key={t.code}
                  href={`/canon/${t.code}`}
                  hrefLang={t.hreflang}
                  className="inline-flex items-center rounded-full border border-[var(--border-color)] bg-[var(--bg-card)] px-2.5 py-0.5 text-[11px] text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                >
                  {t.native}
                </a>
              ))}
            </nav>
          </div>
        </section>
      )}
    </div>
  );
}

