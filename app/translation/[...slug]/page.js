import React, { Suspense, cache } from 'react';
import { notFound } from 'next/navigation';
import { MainAppContent } from '../../page';
import SsrBookArticle from '../../../components/SsrBookArticle';
import {
  SITE_URL,
  TRANSLATION_LANGS,
  PALI_SCRIPT_LIST,
  buildBookSeoMetadata,
  buildCanonicalPath,
  buildPageJsonLd,
} from '../../../services/seoMetadata';
import { parseTranslationRouteParams } from '../../../services/ssrCatalog';
import {
  getAvailableTranslationLangs,
  getTranslatedChapterIndices,
  getTranslatedBookCodes,
  getSsrChapterContent,
} from '../../../services/ssrContent';

export { TRANSLATION_LANGS, PALI_SCRIPT_LIST };

const IS_STATIC_EXPORT =
  process.env.NEXT_EXPORT === 'true' || process.env.STATIC_EXPORT === 'true';

const getCachedAvailLangs = cache(async (bookCode, chapterIndex) =>
  getAvailableTranslationLangs(bookCode, chapterIndex)
);

const getCachedTranslatedChaps = cache(async (bookCode, langCode) =>
  getTranslatedChapterIndices(bookCode, langCode)
);

const getCachedTransContent = cache(async (bookCode, chapterIndex, translationLang, isBookRoot) =>
  getSsrChapterContent({ bookCode, chapterIndex, translationLang, isBookRoot })
);

function extractTransExcerpt(chapterContent) {
  const paras = chapterContent?.paragraphs;
  if (!Array.isArray(paras) || paras.length === 0) return null;
  const body = paras.find((p) => !p.isHeading && (p.translation || p.pali));
  const target = body || paras.find((p) => p.translation || p.pali);
  if (!target) return null;
  const text = target.translation || target.pali || '';
  return text.trim() || null;
}

export async function generateStaticParams() {
  if (!IS_STATIC_EXPORT) {
    // In VPS SSR mode, render all 23 translations x 217 books x chapters dynamically on-demand
    // (cached at the Cloudflare CDN edge via Cache-Control s-maxage=86400).
    return [];
  }
  // Minimal valid static param so offline Flutter STATIC_EXPORT=true build stays fast and clean
  // (sync_web_bundle.sh excludes the top-level translation/ directory from assets/web.zip).
  return [{ slug: ['en', 's0101m.mul'] }];
}

export async function generateMetadata({ params }) {
  const unwrappedParams = params && typeof params.then === 'function' ? await params : params;
  const parsed = parseTranslationRouteParams(unwrappedParams?.slug);

  if (!parsed.valid) {
    notFound();
  }

  const [availableTranslationLangs, chapterContent] = await Promise.all([
    getCachedAvailLangs(parsed.bookCode, parsed.chapterNum ? parsed.chapterIndex : null),
    parsed.chapterNum
      ? getCachedTransContent(parsed.bookCode, parsed.chapterIndex, parsed.translationLang, false)
      : Promise.resolve(null),
  ]);
  const hasTranslation =
    availableTranslationLangs === null || availableTranslationLangs.has(parsed.translationLang);

  const excerpt = parsed.chapterNum && hasTranslation ? extractTransExcerpt(chapterContent) : null;

  const seo = buildBookSeoMetadata(parsed.bookCode, parsed.entry, parsed.chaptersForBook, {
    translationLang: parsed.translationLang,
    chapterNum: parsed.chapterNum,
    availableTranslationLangs,
    excerpt,
  });

  if (!hasTranslation) {
    const romanCanonicalUrl = `${SITE_URL}${buildCanonicalPath({
      bookCode: parsed.bookCode,
      chapterNum: parsed.chapterNum,
    })}`;
    return {
      title: { absolute: seo.title },
      description: seo.description,
      alternates: {
        canonical: romanCanonicalUrl,
      },
      robots: { index: false, follow: true },
    };
  }

  return {
    title: { absolute: seo.title },
    description: seo.description,
    keywords: seo.keywords,
    alternates: {
      canonical: seo.canonicalUrl,
      languages: seo.alternatesLanguages,
    },
    openGraph: {
      title: seo.title,
      description: seo.description,
      url: seo.canonicalUrl,
      siteName: 'Chaṭṭha Saṅgāyana Tipiṭaka Pāḷi',
      locale: seo.ogLocale,
      alternateLocales: ['en_US', 'vi_VN', 'my_MM', 'th_TH', 'si_LK', 'de_DE', 'ja_JP', 'hi_IN', 'zh_CN', 'pt_PT'],
      type: 'article',
      images: [
        {
          url: '/android-chrome-512x512.png',
          width: 512,
          height: 512,
          alt: seo.displayTitle,
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title: seo.title,
      description: seo.description,
      images: ['/android-chrome-512x512.png'],
    },
  };
}

export default async function TranslationPage({ params }) {
  const unwrappedParams = params && typeof params.then === 'function' ? await params : params;
  const parsed = parseTranslationRouteParams(unwrappedParams?.slug);

  if (!parsed.valid) {
    notFound();
  }

  const [availableTranslationLangs, availableChapterIndices, translatedBookCodes, chapterContent] = await Promise.all([
    getCachedAvailLangs(parsed.bookCode, parsed.chapterNum ? parsed.chapterIndex : null),
    getCachedTranslatedChaps(parsed.bookCode, parsed.translationLang),
    getTranslatedBookCodes(parsed.translationLang),
    getCachedTransContent(
      parsed.bookCode,
      parsed.chapterIndex,
      parsed.translationLang,
      !parsed.chapterNum
    ),
  ]);

  const hasTranslation =
    availableTranslationLangs === null || availableTranslationLangs.has(parsed.translationLang);

  const excerpt = parsed.chapterNum && hasTranslation ? extractTransExcerpt(chapterContent) : null;

  const seo = buildBookSeoMetadata(parsed.bookCode, parsed.entry, parsed.chaptersForBook, {
    translationLang: parsed.translationLang,
    chapterNum: parsed.chapterNum,
    availableTranslationLangs,
    excerpt,
  });

  const effectiveCanonicalUrl = hasTranslation
    ? seo.canonicalUrl
    : `${SITE_URL}${buildCanonicalPath({
        bookCode: parsed.bookCode,
        chapterNum: parsed.chapterNum,
      })}`;

  const { primaryJsonLd, breadcrumbJsonLd } = hasTranslation
    ? buildPageJsonLd(parsed.bookCode, parsed.entry, parsed.chaptersForBook, seo)
    : { primaryJsonLd: null, breadcrumbJsonLd: null };

  const ssrArticle = (
    <SsrBookArticle
      bookCode={parsed.bookCode}
      entry={parsed.entry}
      chaptersForBook={parsed.chaptersForBook}
      seo={seo}
      chapterContent={chapterContent}
      availableTranslationLangs={availableTranslationLangs}
      availableChapterIndices={availableChapterIndices}
      translatedBookCodes={translatedBookCodes}
    />
  );

  return (
    <>
      {primaryJsonLd && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(primaryJsonLd) }}
        />
      )}
      {breadcrumbJsonLd && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbJsonLd) }}
        />
      )}
      <Suspense
        fallback={
          <div className="flex h-screen items-center justify-center bg-[var(--bg-primary)]">
            Loading Tipiṭaka Translation...
          </div>
        }
      >
        <MainAppContent
          params={unwrappedParams}
          ssrContent={ssrArticle}
          initialRoute={{
            bookCode: parsed.bookCode,
            scriptPrefix: null,
            translationLang: parsed.translationLang,
            chapterNum: parsed.chapterNum,
            canonicalUrl: effectiveCanonicalUrl,
            fromTranslationRoute: true,
            ssrBookPreview:
              !parsed.chapterNum && hasTranslation && chapterContent?.paragraphs?.length
                ? {
                    bookCode: parsed.bookCode,
                    langCode: parsed.translationLang,
                    langNative: seo.langMeta?.native || parsed.translationLang,
                    langName: seo.langMeta?.name || parsed.translationLang,
                    langBcp47: seo.langMeta?.bcp47 || parsed.translationLang,
                    commonName: seo.commonName || null,
                    description: seo.description,
                    chapterIndex: chapterContent.chapterIndex ?? 0,
                    chapterTitle: parsed.chaptersForBook?.[chapterContent.chapterIndex ?? 0]?.title || null,
                    paragraphs: chapterContent.paragraphs
                      .filter((p) => p.translation)
                      .slice(0, 12)
                      .map((p) => ({ paraIndex: p.paraIndex, pali: p.pali || null, translation: p.translation })),
                  }
                : null,
          }}
        />
      </Suspense>
    </>
  );
}
