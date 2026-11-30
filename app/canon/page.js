import React from 'react';
import CanonDirectoryView from '../../components/CanonDirectoryView';
import { CANON_FAQS, getCanonHubCopy } from '../../services/canonDirectory';
import { SITE_URL, TRANSLATION_LANGS } from '../../services/seoMetadata';
import { getBooksCatalog, getChaptersByBook } from '../../services/ssrCatalog';

const CANON_COPY = getCanonHubCopy(null);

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

export const metadata = {
  title: { absolute: CANON_COPY.title },
  description: CANON_COPY.description,
  keywords: [
    'Pali Canon',
    'Tipitaka books list',
    'Chattha Sangayana Tipitaka',
    'Dhammapada',
    'Digha Nikaya',
    'Majjhima Nikaya',
    'Samyutta Nikaya',
    'Anguttara Nikaya',
    'Khuddaka Nikaya',
    'Vinaya Pitaka',
    'Abhidhamma Pitaka',
    'Atthakatha',
    'Visuddhimagga',
  ],
  alternates: {
    canonical: `${SITE_URL}/canon`,
    languages: buildCanonHreflangs(),
  },
  openGraph: {
    title: CANON_COPY.title,
    description: CANON_COPY.description,
    url: `${SITE_URL}/canon`,
    siteName: 'Chaṭṭha Saṅgāyana Tipiṭaka Pāḷi',
    locale: 'en_US',
    type: 'website',
    images: [
      {
        url: '/android-chrome-512x512.png',
        width: 512,
        height: 512,
        alt: CANON_COPY.h1,
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: CANON_COPY.title,
    description: CANON_COPY.description,
    images: ['/android-chrome-512x512.png'],
  },
};

export default function CanonIndexPage() {
  const catalog = getBooksCatalog();
  const chaptersByBook = getChaptersByBook();
  const books = Object.entries(catalog)
    .map(([code, entry]) => ({ ...entry, code }))
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));

  const collectionJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    '@id': `${SITE_URL}/canon#collection`,
    name: CANON_COPY.h1,
    description: CANON_COPY.description,
    url: `${SITE_URL}/canon`,
    inLanguage: ['pi', 'en'],
    isPartOf: { '@id': `${SITE_URL}/#website` },
    numberOfItems: books.length,
  };

  const breadcrumbJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE_URL}/` },
      { '@type': 'ListItem', position: 2, name: 'Pāḷi Canon (217 Books)', item: `${SITE_URL}/canon` },
    ],
  };

  const faqJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: CANON_FAQS.map((f) => ({
      '@type': 'Question',
      name: f.q,
      acceptedAnswer: { '@type': 'Answer', text: f.a },
    })),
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
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(faqJsonLd) }}
      />
      <CanonDirectoryView books={books} chaptersByBook={chaptersByBook} langMeta={null} />
    </>
  );
}
