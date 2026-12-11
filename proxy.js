import { NextResponse } from 'next/server';
import { getBooksCatalog, getChaptersByBook } from './services/ssrCatalog';
import { prefersMarkdownAccept } from './services/ssrMarkdown';

const VALID_TRANSLATION_LANGS = new Set([
  'en', 'vi', 'my', 'my_nissaya', 'si', 'zh', 'th', 'km', 'lo', 'ta', 'hi',
  'id', 'es', 'fr', 'de', 'ja', 'pt', 'ru', 'ko', 'ne', 'be', 'cs', 'mr', 'ms', 'kn', 'gu', 'te',
]);

const QUERY_LANG_ALIASES = {
  english: 'en',
  vietnamese: 'vi',
  viet: 'vi',
  myanmar: 'my',
  burmese: 'my',
  sinhala: 'si',
  sinhalese: 'si',
  chinese: 'zh',
  khmer: 'km',
  cambodian: 'km',
  thai: 'th',
  lao: 'lo',
  tamil: 'ta',
  hindi: 'hi',
  german: 'de',
  japanese: 'ja',
  korean: 'ko',
  indonesian: 'id',
  nepali: 'ne',
  bengali: 'be',
  bn: 'be',
  spanish: 'es',
  french: 'fr',
  portuguese: 'pt',
  russian: 'ru',
  czech: 'cs',
  marathi: 'mr',
  malay: 'ms',
  melayu: 'ms',
  kannada: 'kn',
  gujarati: 'gu',
  telugu: 'te',
  my_nissaya: 'my_nissaya',
  nissaya: 'my_nissaya',
  burmese_nissaya: 'my_nissaya',
};

const SCRIPT_PREFIX_RE = /^(?:si|hi|thai|laos|my|km|beng|gurm|tham|guja|telu|kann|mala|brah|tibt|cyrl)\./i;
const BOOK_CODE_RE = /^[a-z0-9_.-]+\.(?:mul|att|tik|nrf)$/i;
const LEGACY_CHAP_SUFFIX_RE = /^((?:(?:si|hi|thai|laos|my|km|beng|gurm|tham|guja|telu|kann|mala|brah|tibt|cyrl)\.)?[a-z0-9_.-]+\.(?:mul|att|tik|nrf))(\d+)$/i;

function normalizeRequestedLang(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^(?:fts_)?(?:translation_)?/i, '')
    .replace(/\.db$/i, '');
  if (!cleaned || cleaned === 'pali' || cleaned === 'tipitaka') return null;
  const mapped = QUERY_LANG_ALIASES[cleaned] || cleaned;
  return VALID_TRANSLATION_LANGS.has(mapped) ? mapped : null;
}

/**
 * Next.js Proxy for:
 * 1. Canonicalizing legacy /book/{code}?l={lang} (and /book/{code}/{chapter}?l={lang})
 *    requests to clean SSR /translation/{lang}/{code} (or /translation/{lang}/{code}/{chapter}) URLs.
 * 2. AI Agent Content Negotiation (Accept: text/markdown per RFC / llmstxt.org).
 */
const SCRIPT_PREFIX_TO_BCP47 = {
  si: 'pi-Sinh',
  hi: 'pi-Deva',
  thai: 'pi-Thai',
  laos: 'pi-Laoo',
  my: 'pi-Mymr',
  km: 'pi-Khmr',
  beng: 'pi-Beng',
  gurm: 'pi-Guru',
  tham: 'pi-Lana',
  guja: 'pi-Gujr',
  telu: 'pi-Telu',
  kann: 'pi-Knda',
  mala: 'pi-Mlym',
  brah: 'pi-Brah',
  tibt: 'pi-Tibt',
  cyrl: 'pi-Cyrl',
};

function resolveContentLanguage(pathname) {
  if (!pathname || typeof pathname !== 'string') return null;
  if (pathname.startsWith('/translation/')) {
    const seg = pathname.slice('/translation/'.length).split('/')[0];
    if (seg && VALID_TRANSLATION_LANGS.has(seg)) {
      if (seg === 'be') return 'bn';
      if (seg === 'my_nissaya') return 'my-MM';
      return seg;
    }
  }
  if (pathname.startsWith('/canon/')) {
    const seg = pathname.slice('/canon/'.length).split('/')[0];
    if (seg && VALID_TRANSLATION_LANGS.has(seg)) {
      if (seg === 'be') return 'bn';
      if (seg === 'my_nissaya') return 'my-MM';
      return seg;
    }
  }
  if (pathname.startsWith('/book/')) {
    const seg = pathname.slice('/book/'.length).split('/')[0] || '';
    const m = seg.match(SCRIPT_PREFIX_RE);
    if (m) {
      const pref = m[0].slice(0, -1).toLowerCase();
      return SCRIPT_PREFIX_TO_BCP47[pref] || 'pi';
    }
    return 'pi';
  }
  return null;
}

export function proxy(request) {
  const accept = request.headers.get('accept') || '';
  const pathname = request.nextUrl.pathname;

  const isStaticAsset = /\.(txt|json|xml|css|js|mjs|ico|png|svg|jpe?g|webp|woff2?|ttf|zip|gz)$/i.test(pathname);
  const isHtmlDoc = /\.html?$/i.test(pathname);
  const isStaticDoc = isStaticAsset || isHtmlDoc || /\.md$/i.test(pathname);

  // 0. Legacy root entrypoints (/mula, /mula.html) -> 301 /
  if (pathname === '/mula' || pathname === '/mula.html') {
    const target = request.nextUrl.clone();
    target.pathname = '/';
    const redirectResp = NextResponse.redirect(target, 301);
    redirectResp.headers.set('Cache-Control', 'public, s-maxage=86400, stale-while-revalidate=604800');
    return redirectResp;
  }

  // 1. Canonicalize legacy /chapter/* -> 301 /book/* (or /translation/*), /book/{code}{N} -> 301 /book/{code}/{N+1},
  //    and /book/{code}(/{ch})?l={lang} -> 301 /translation/{lang}/{code}(/{ch})
  const isBookPath = pathname.startsWith('/book/') && !isStaticDoc;
  const isLegacyChapterPath = pathname.startsWith('/chapter/') && !isStaticDoc;
  if (isBookPath || isLegacyChapterPath) {
    const sp = request.nextUrl.searchParams;
    const rawLang = sp.get('l') || sp.get('lang') || sp.get('db');
    const langCode = normalizeRequestedLang(rawLang);
    const segs = pathname.replace(/^\/(?:book|chapter)\//, '').split('/').filter(Boolean);
    const safeDecode = (s) => {
      try {
        return decodeURIComponent(s);
      } catch (_) {
        return '';
      }
    };
    const bookSeg = segs[0] ? safeDecode(segs[0]) : '';
    const chapSeg = segs[1] ? safeDecode(segs[1]) : '';

    // 1a. Legacy 0-based chapter suffix (/book/s0102m.mul8 or /chapter/abh03m10.mul8 -> 301 /book/{code}/{N+1})
    // Only redirect valid catalog books and in-range chapter indices so bogus URLs 404 directly (no 301->404 chains).
    if (segs.length === 1 && bookSeg) {
      const legacyMatch = bookSeg.match(LEGACY_CHAP_SUFFIX_RE);
      if (legacyMatch) {
        const baseBook = legacyMatch[1];
        const zeroIdx = parseInt(legacyMatch[2], 10);
        const chapNum = zeroIdx + 1;
        const catalog = getBooksCatalog();
        const chaptersByBook = getChaptersByBook();
        const hasScriptPrefix = SCRIPT_PREFIX_RE.test(baseBook);
        const cleanBookCode = hasScriptPrefix ? baseBook.replace(SCRIPT_PREFIX_RE, '') : baseBook;
        const baseChaps = chaptersByBook.get(cleanBookCode) || [];
        const isValidLegacy =
          Boolean(catalog[cleanBookCode]) &&
          (!hasScriptPrefix || baseBook.startsWith(baseBook.match(SCRIPT_PREFIX_RE)[0].toLowerCase())) &&
          Number.isInteger(zeroIdx) &&
          zeroIdx >= 0 &&
          zeroIdx < baseChaps.length;

        if (isValidLegacy) {
          const target = request.nextUrl.clone();
          if (langCode && !hasScriptPrefix) {
            target.pathname = `/translation/${langCode}/${cleanBookCode}/${chapNum}`;
            target.searchParams.delete('l');
            target.searchParams.delete('lang');
            target.searchParams.delete('db');
          } else {
            target.pathname = `/book/${baseBook}/${chapNum}`;
          }
          const redirectResp = NextResponse.redirect(target, 301);
          redirectResp.headers.set('Cache-Control', 'public, s-maxage=86400, stale-while-revalidate=604800');
          return redirectResp;
        }
      }
    }

    // 1b. Legacy /chapter/{code}(/{chapter}) -> 301 /book/{code}(/{chapter}) (or /translation/{lang}/...)
    if (
      isLegacyChapterPath &&
      segs.length >= 1 &&
      segs.length <= 2 &&
      bookSeg &&
      (!chapSeg || /^[1-9]\d*$/.test(chapSeg))
    ) {
      const hasScriptPrefix = SCRIPT_PREFIX_RE.test(bookSeg);
      const cleanBookCode = hasScriptPrefix ? bookSeg.replace(SCRIPT_PREFIX_RE, '') : bookSeg;
      if (BOOK_CODE_RE.test(cleanBookCode)) {
        const catalog = getBooksCatalog();
        const chapsForBook = getChaptersByBook().get(cleanBookCode) || [];
        const chapNum = chapSeg ? parseInt(chapSeg, 10) : null;
        const isValidChapterRoute =
          Boolean(catalog[cleanBookCode]) &&
          (!hasScriptPrefix || bookSeg.startsWith(bookSeg.match(SCRIPT_PREFIX_RE)[0].toLowerCase())) &&
          (!chapNum || (chapNum >= 1 && chapNum <= chapsForBook.length));

        if (isValidChapterRoute) {
          const target = request.nextUrl.clone();
          if (langCode && !hasScriptPrefix) {
            target.pathname = chapSeg
              ? `/translation/${langCode}/${cleanBookCode}/${chapSeg}`
              : `/translation/${langCode}/${cleanBookCode}`;
            target.searchParams.delete('l');
            target.searchParams.delete('lang');
            target.searchParams.delete('db');
          } else {
            target.pathname = chapSeg ? `/book/${bookSeg}/${chapSeg}` : `/book/${bookSeg}`;
          }
          const redirectResp = NextResponse.redirect(target, 301);
          redirectResp.headers.set('Cache-Control', 'public, s-maxage=86400, stale-while-revalidate=604800');
          return redirectResp;
        }
      }
    }

    // 1c. Legacy ?l={lang} on valid Roman book URLs -> 301 /translation/{lang}/{book_code}(/{chapter})
    // Validate against catalog & chapter bounds so invalid books/chapters return direct HTTP 404.
    if (langCode) {
      // Only redirect clean Roman book URLs (preserve script-prefixed /book/{script}.{code}?l= if explicitly combined)
      if (
        segs.length <= 2 &&
        bookSeg &&
        !SCRIPT_PREFIX_RE.test(bookSeg) &&
        BOOK_CODE_RE.test(bookSeg) &&
        (!chapSeg || /^[1-9]\d*$/.test(chapSeg))
      ) {
        const catalog = getBooksCatalog();
        const chapsForBook = getChaptersByBook().get(bookSeg) || [];
        const chapNum = chapSeg ? parseInt(chapSeg, 10) : null;
        const isValidTarget =
          Boolean(catalog[bookSeg]) &&
          (!chapNum || (chapNum >= 1 && chapNum <= chapsForBook.length));

        if (isValidTarget) {
          const target = request.nextUrl.clone();
          target.pathname = chapSeg ? `/translation/${langCode}/${bookSeg}/${chapSeg}` : `/translation/${langCode}/${bookSeg}`;
          target.searchParams.delete('l');
          target.searchParams.delete('lang');
          target.searchParams.delete('db');
          const redirectResp = NextResponse.redirect(target, 301);
          redirectResp.headers.set('Cache-Control', 'public, s-maxage=86400, stale-while-revalidate=604800');
          return redirectResp;
        }
      }
    }
  }

  // 2. Markdown for Agents Content Negotiation (Accept: text/markdown per llmstxt.org & Cloudflare Markdown for Agents)
  if (prefersMarkdownAccept(accept) && !pathname.startsWith('/api/') && !isStaticAsset) {
    const cleanPath = pathname.replace(/^\/+/, '');
    const rewriteUrl = request.nextUrl.clone();
    if (rewriteUrl.hostname === 'localhost' || rewriteUrl.hostname === '127.0.0.1') {
      rewriteUrl.protocol = 'http:';
    }
    rewriteUrl.pathname = cleanPath ? `/api/markdown/${cleanPath}` : '/api/markdown';
    const response = NextResponse.rewrite(rewriteUrl);
    response.headers.set('Vary', 'Accept');
    return response;
  }

  const nextResp = NextResponse.next();
  if (!pathname.startsWith('/api/') && !isStaticAsset) {
    nextResp.headers.set('Vary', 'Accept');
    const contentLang = resolveContentLanguage(pathname);
    if (contentLang) {
      nextResp.headers.set('Content-Language', contentLang);
    }
  }
  return nextResp;
}

export default proxy;

export const config = {
  matcher: [
    /*
     * Match all request paths except:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - fonts, icons, static assets
     */
    '/((?!_next/static|_next/image|fonts/|icons/|favicon.ico).*)',
  ],
};
