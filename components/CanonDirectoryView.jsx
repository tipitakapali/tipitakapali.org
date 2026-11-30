import React from 'react';
import {
  POPULAR_BOOKS,
  CANON_FAQS,
  getCanonHubCopy,
  getCommonBookName,
} from '../services/canonDirectory.js';
import {
  TRANSLATION_LANGS,
  extractBookOwnTitleAndContext,
} from '../services/seoMetadata.js';

const LAYER_ORDER = ['Mūla', 'Aṭṭhakathā', 'Ṭīkā', 'Añña'];

function getLayerDisplayLabel(layer) {
  switch (layer) {
    case 'Mūla':
      return 'Mūla — Canonical Root Texts (Vinaya, Sutta, Abhidhamma)';
    case 'Aṭṭhakathā':
      return 'Aṭṭhakathā — Classical Commentaries';
    case 'Ṭīkā':
      return 'Ṭīkā — Sub-commentaries';
    default:
      return 'Añña — Visuddhimagga, Grammars & Treatises';
  }
}

export default function CanonDirectoryView({
  books = [],
  chaptersByBook = {},
  langMeta = null,
  translatedBookCodes = null,
}) {
  const copy = getCanonHubCopy(langMeta);
  const langCode = langMeta?.code || null;

  const allowedSet =
    translatedBookCodes instanceof Set
      ? translatedBookCodes
      : Array.isArray(translatedBookCodes)
        ? new Set(translatedBookCodes)
        : null;

  const filteredBooks = allowedSet
    ? books.filter((b) => allowedSet.has(b.code))
    : books;

  const visiblePopularBooks = allowedSet
    ? POPULAR_BOOKS.filter((b) => allowedSet.has(b.code))
    : POPULAR_BOOKS;

  const buildBookHref = (bookCode) =>
    langCode ? `/translation/${langCode}/${bookCode}` : `/book/${bookCode}`;

  // Group books cleanly by Layer (Mūla / Aṭṭhakathā / Ṭīkā / Añña) -> Collection
  const groupedByLayer = new Map(LAYER_ORDER.map((l) => [l, new Map()]));
  for (const book of filteredBooks) {
    const code = book.code;
    const ctx = extractBookOwnTitleAndContext(code, book);
    const layer = LAYER_ORDER.includes(ctx.layerLabel) ? ctx.layerLabel : 'Añña';
    const groupName = ctx.parentLabel || ctx.pitakaLabel || 'Tipiṭaka';
    const layerMap = groupedByLayer.get(layer);
    if (!layerMap.has(groupName)) layerMap.set(groupName, []);
    const chList =
      chaptersByBook instanceof Map
        ? chaptersByBook.get(code) || []
        : chaptersByBook?.[code] || [];
    layerMap.get(groupName).push({
      code,
      ownTitle: ctx.ownTitle,
      commonName: getCommonBookName(code, langCode) || getCommonBookName(code, null),
      chapterCount: chList.length || book.chapter_count || 0,
      pitaka: ctx.pitakaLabel,
    });
  }

  return (
    <div className="canon-page" lang={langMeta ? langMeta.bcp47 : 'en'}>
      <header className="canon-topbar">
        <div className="canon-topbar-inner">
          <a href="/" className="canon-brand">
            <img
              src="/tipitakapali_org_logo.svg"
              alt="TipitakaPali.org"
              width={28}
              height={28}
              className="canon-brand-logo"
            />
            <span>TipiṭakaPali.org</span>
          </a>
          <nav className="canon-topnav" aria-label="Primary navigation">
            <a href="/" className="canon-nav-link">
              {copy.backToReaderLabel}
            </a>
            <a
              href="/canon"
              aria-current={!langCode ? 'page' : undefined}
              className={!langCode ? 'canon-nav-link canon-nav-active' : 'canon-nav-link'}
            >
              Pāḷi Canon (217)
            </a>
            <a href="/pali-script-converter" className="canon-nav-link">
              Script Converter
            </a>
            <a href="/download" className="canon-nav-link">
              Download Apps
            </a>
            <a href="/info" className="canon-nav-link">
              About & Guide
            </a>
          </nav>
        </div>
      </header>

      <main className="canon-container">
        <nav className="ssr-breadcrumb" aria-label="Breadcrumb">
          <ol className="ssr-breadcrumb-list">
            <li>
              <a href="/">Tipiṭaka Pāḷi</a>
            </li>
            {langMeta ? (
              <>
                <li>
                  <a href="/canon">Pāḷi Canon</a>
                </li>
                <li aria-current="page">
                  <span>
                    {langMeta.native} ({langMeta.name})
                  </span>
                </li>
              </>
            ) : (
              <li aria-current="page">
                <span>Complete Pāḷi Canon (217 Books)</span>
              </li>
            )}
          </ol>
        </nav>

        <section className="canon-hero">
          <h1 className="canon-h1">{copy.h1}</h1>
          <p className="canon-intro">{copy.intro}</p>
          <div className="canon-stats">
            <span className="canon-stat-pill">
              {filteredBooks.length} {filteredBooks.length === 1 ? 'Book' : 'Books'}
            </span>
            <span className="canon-stat-pill">17 Pāḷi Scripts</span>
            <span className="canon-stat-pill">23 Modern Translations</span>
            <span className="canon-stat-pill">DPD + 387K+ Bold Definitions</span>
          </div>
        </section>

        <section className="canon-section" aria-labelledby="canon-langs-heading">
          <h2 id="canon-langs-heading" className="canon-h2">
            Browse by Language ({TRANSLATION_LANGS.length + 1})
          </h2>
          <nav aria-label="Canon languages">
            <ul className="ssr-pill-list">
              <li>
                <a
                  href="/canon"
                  hrefLang="pi"
                  aria-current={!langCode ? 'page' : undefined}
                  className={!langCode ? 'ssr-pill ssr-pill-active' : 'ssr-pill'}
                >
                  Pāḷi (Original Tipiṭaka)
                </a>
              </li>
              {TRANSLATION_LANGS.map((t) => {
                const isCurrent = langCode === t.code;
                return (
                  <li key={t.code}>
                    <a
                      href={`/canon/${t.code}`}
                      hrefLang={t.hreflang}
                      aria-current={isCurrent ? 'page' : undefined}
                      className={isCurrent ? 'ssr-pill ssr-pill-active' : 'ssr-pill'}
                    >
                      {t.native} ({t.name})
                    </a>
                  </li>
                );
              })}
            </ul>
          </nav>
        </section>

        {visiblePopularBooks.length > 0 && (
          <section className="canon-section" aria-labelledby="canon-popular-heading">
            <h2 id="canon-popular-heading" className="canon-h2">
              {copy.popularHeading}
            </h2>
            <div className="canon-popular-grid">
              {visiblePopularBooks.map((item) => {
                const displayCommon = getCommonBookName(item.code, langCode) || item.commonName;
                return (
                  <a
                    key={item.code}
                    href={buildBookHref(item.code)}
                    className="canon-book-card"
                  >
                    <div className="canon-book-card-head">
                      <span className="canon-book-common">{displayCommon}</span>
                      <span className="canon-book-group">{item.group}</span>
                    </div>
                    <div className="canon-book-pali">{item.paliName}</div>
                    <div className="canon-book-sub">{item.subtitle}</div>
                  </a>
                );
              })}
            </div>
          </section>
        )}

        <section className="canon-section" aria-labelledby="canon-all-heading">
          <h2 id="canon-all-heading" className="canon-h2">
            {copy.allBooksHeading} ({filteredBooks.length})
          </h2>

          {LAYER_ORDER.map((layer) => {
            const groupMap = groupedByLayer.get(layer);
            if (!groupMap || groupMap.size === 0) return null;
            return (
              <div key={layer} className="canon-layer-block">
                <h3 className="canon-layer-h3">{getLayerDisplayLabel(layer)}</h3>
                <div className="canon-collection-list">
                  {Array.from(groupMap.entries()).map(([groupName, items]) => (
                    <div key={groupName} className="canon-collection-group">
                      <h4 className="canon-group-h4">{groupName}</h4>
                      <ul className="canon-book-links">
                        {items.map((item) => (
                          <li key={item.code} className="canon-book-item">
                            <a href={buildBookHref(item.code)} className="canon-book-link">
                              <span className="canon-book-link-title">
                                {item.commonName &&
                                item.commonName.toLowerCase() !== item.ownTitle.toLowerCase()
                                  ? `${item.commonName} — ${item.ownTitle}`
                                  : item.ownTitle}
                              </span>
                              <span className="canon-book-link-meta">
                                {item.code}
                                {item.chapterCount > 0 ? ` · ${item.chapterCount} ch` : ''}
                              </span>
                            </a>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </section>

        {!langCode && (
          <section className="canon-section" aria-labelledby="canon-faq-heading">
            <h2 id="canon-faq-heading" className="canon-h2">
              Frequently Asked Questions about the Pāḷi Canon
            </h2>
            <dl className="canon-faq-list">
              {CANON_FAQS.map((faq) => (
                <div key={faq.q} className="canon-faq-item">
                  <dt className="canon-faq-q">{faq.q}</dt>
                  <dd className="canon-faq-a">{faq.a}</dd>
                </div>
              ))}
            </dl>
          </section>
        )}

        <footer className="canon-footer">
          <p>
            Chaṭṭha Saṅgāyana Tipiṭaka Pāḷi (VRI / CSCD) ·{' '}
            <a href="/">Reader</a> · <a href="/canon">All 217 Books</a> ·{' '}
            <a href="/download">Offline Apps</a> ·{' '}
            <a href="/privacy_policy.html">Privacy</a>
          </p>
        </footer>
      </main>
    </div>
  );
}
