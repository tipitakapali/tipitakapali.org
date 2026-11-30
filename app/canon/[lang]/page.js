import React from 'react';
import { notFound } from 'next/navigation';
import CanonDirectoryView from '../../../components/CanonDirectoryView';
import { getCanonHubCopy } from '../../../services/canonDirectory';
import {
  SITE_URL,
  TRANSLATION_LANGS,
  getTranslationLangMeta,
} from '../../../services/seoMetadata';
import { getBooksCatalog, getChaptersByBook } from '../../../services/ssrCatalog';
import { getTranslatedBookCodes } from '../../../services/ssrContent';

const IS_OFFLINE_APP = process.env.NEXT_PUBLIC_OFFLINE_APP === 'true';

function buildCanonHreflangs() {
  const languages = {
    'x-default': `${SITE_URL}/canon`,
    pi: `${SITE_URL}/canon`,
  };
  for (const t of TRANSLATION_LANGS) {
    if (!Object.prototype.hasOwnProperty.call(languages, t.hreflang)) {
      languages[t.hreflang] = `${SITE_URL}/canon/${t.code}`;
    }
  }
  return languages;
}

export async function generateStaticParams() {
  if (IS_OFFLINE_APP) {
    return [{ lang: 'en' }];
  }
  return TRANSLATION_LANGS.map((t) => ({ lang: t.code }));
}

export async function generateMetadata({ params }) {
  const unwrapped = params && typeof params.then === 'function' ? await params : params;
  const langCode = unwrapped?.lang;
  const langMeta = getTranslationLangMeta(langCode);
  if (!langMeta) {
    notFound();
  }

  const copy = getCanonHubCopy(langMeta);
  const canonicalUrl = `${SITE_URL}/canon/${langMeta.code}`;

  return {
    title: { absolute: copy.title },
    description: copy.description,
    keywords: [
      `Tipitaka ${langMeta.name}`,
      `Pali Canon ${langMeta.name}`,
      `Tipitaka ${langMeta.native}`,
      'Chaṭṭha Saṅgāyana Tipiṭaka',
      'Dhammapada',
      'TipitakaPali.org',
    ],
    alternates: {
      canonical: canonicalUrl,
      languages: buildCanonHreflangs(),
    },
    openGraph: {
      title: copy.title,
      description: copy.description,
      url: canonicalUrl,
      siteName: 'Chaṭṭha Saṅgāyana Tipiṭaka Pāḷi',
      locale: langMeta.ogLocale,
      type: 'website',
      images: [
        {
          url: '/android-chrome-512x512.png',
          width: 512,
          height: 512,
          alt: copy.h1,
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title: copy.title,
      description: copy.description,
      images: ['/android-chrome-512x512.png'],
    },
  };
}

export default async function LocalizedCanonPage({ params }) {
  const unwrapped = params && typeof params.then === 'function' ? await params : params;
  const langCode = unwrapped?.lang;
  const langMeta = getTranslationLangMeta(langCode);
  if (!langMeta) {
    notFound();
  }

  const catalog = getBooksCatalog();
  const chaptersByBook = getChaptersByBook();
  const books = Object.entries(catalog)
    .map(([code, entry]) => ({ ...entry, code }))
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));

  const translatedBookCodes = await getTranslatedBookCodes(langMeta.code);
  const copy = getCanonHubCopy(langMeta);
  const canonicalUrl = `${SITE_URL}/canon/${langMeta.code}`;

  const collectionJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    '@id': `${canonicalUrl}#collection`,
    name: copy.h1,
    description: copy.description,
    url: canonicalUrl,
    inLanguage: [langMeta.bcp47, 'pi'],
    isPartOf: { '@id': `${SITE_URL}/#website` },
    numberOfItems:
      translatedBookCodes instanceof Set ? translatedBookCodes.size : books.length,
  };

  const breadcrumbJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE_URL}/` },
      { '@type': 'ListItem', position: 2, name: 'Pāḷi Canon', item: `${SITE_URL}/canon` },
      {
        '@type': 'ListItem',
        position: 3,
        name: `${langMeta.native} (${langMeta.name})`,
        item: canonicalUrl,
      },
    ],
  };

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(collectionJsonLd) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbJsonLd) }}
      />
      <CanonDirectoryView
        books={books}
        chaptersByBook={chaptersByBook}
        langMeta={langMeta}
        translatedBookCodes={translatedBookCodes}
      />
    </>
  );
}
