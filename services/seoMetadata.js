import {
  capitalizePali,
  convertPaliScript,
  SCRIPT_URL_PREFIXES,
} from "./transliterate.js";
import { getCommonBookName } from "./canonDirectory.js";

export const SITE_URL = "https://tipitakapali.org";

export const DEFAULT_SEO_TITLE =
  "Tipitaka Pali: the complete Tipitaka Canon — with AI & Translations";
export const DEFAULT_SEO_DESCRIPTION =
  "Read the Chaṭṭha Saṅgāyana Tipiṭaka - Pāḷi Canon in 17+ scripts with 27+ translations, AI-assisted aids, DPD dictionary, 387K+ definitions, and fast search.";

export const TRANSLATION_LANGS = [
  {
    code: "en",
    name: "English",
    native: "English",
    bcp47: "en",
    hreflang: "en",
    ogLocale: "en_US",
  },
  {
    code: "vi",
    name: "Vietnamese",
    native: "Tiếng Việt",
    bcp47: "vi",
    hreflang: "vi",
    ogLocale: "vi_VN",
  },
  {
    code: "my",
    name: "Myanmar / Burmese",
    native: "မြန်မာ",
    bcp47: "my",
    hreflang: "my",
    ogLocale: "my_MM",
  },
  {
    code: "my_nissaya",
    name: "Myanmar Nissaya",
    native: "မြန်မာ နိဿယ",
    bcp47: "my-MM",
    hreflang: "my-MM",
    ogLocale: "my_MM",
  },
  {
    code: "si",
    name: "Sinhala",
    native: "සිංහල",
    bcp47: "si",
    hreflang: "si",
    ogLocale: "si_LK",
  },
  {
    code: "zh",
    name: "Chinese",
    native: "中文",
    bcp47: "zh",
    hreflang: "zh",
    ogLocale: "zh_CN",
  },
  {
    code: "th",
    name: "Thai",
    native: "ไทย",
    bcp47: "th",
    hreflang: "th",
    ogLocale: "th_TH",
  },
  {
    code: "km",
    name: "Khmer",
    native: "ភាសាខ្មែរ",
    bcp47: "km",
    hreflang: "km",
    ogLocale: "km_KH",
  },
  {
    code: "lo",
    name: "Lao",
    native: "ລາວ",
    bcp47: "lo",
    hreflang: "lo",
    ogLocale: "lo_LA",
  },
  {
    code: "ta",
    name: "Tamil",
    native: "தமிழ்",
    bcp47: "ta",
    hreflang: "ta",
    ogLocale: "ta_IN",
  },
  {
    code: "hi",
    name: "Hindi",
    native: "हिन्दी",
    bcp47: "hi",
    hreflang: "hi",
    ogLocale: "hi_IN",
  },
  {
    code: "id",
    name: "Indonesian",
    native: "Bahasa Indonesia",
    bcp47: "id",
    hreflang: "id",
    ogLocale: "id_ID",
  },
  {
    code: "es",
    name: "Spanish",
    native: "Español",
    bcp47: "es",
    hreflang: "es",
    ogLocale: "es_ES",
  },
  {
    code: "fr",
    name: "French",
    native: "Français",
    bcp47: "fr",
    hreflang: "fr",
    ogLocale: "fr_FR",
  },
  {
    code: "de",
    name: "German",
    native: "Deutsch",
    bcp47: "de",
    hreflang: "de",
    ogLocale: "de_DE",
  },
  {
    code: "ja",
    name: "Japanese",
    native: "日本語",
    bcp47: "ja",
    hreflang: "ja",
    ogLocale: "ja_JP",
  },
  {
    code: "pt",
    name: "Portuguese",
    native: "Português",
    bcp47: "pt",
    hreflang: "pt",
    ogLocale: "pt_PT",
  },
  {
    code: "ru",
    name: "Russian",
    native: "Русский",
    bcp47: "ru",
    hreflang: "ru",
    ogLocale: "ru_RU",
  },
  {
    code: "ko",
    name: "Korean",
    native: "한국어",
    bcp47: "ko",
    hreflang: "ko",
    ogLocale: "ko_KR",
  },
  {
    code: "ne",
    name: "Nepali",
    native: "नेपाली",
    bcp47: "ne",
    hreflang: "ne",
    ogLocale: "ne_NP",
  },
  {
    code: "be",
    name: "Bengali",
    native: "বাংলা",
    bcp47: "bn",
    hreflang: "bn",
    ogLocale: "bn_BD",
  },
  {
    code: "cs",
    name: "Czech",
    native: "Čeština",
    bcp47: "cs",
    hreflang: "cs",
    ogLocale: "cs_CZ",
  },
  {
    code: "mr",
    name: "Marathi",
    native: "मराठी",
    bcp47: "mr",
    hreflang: "mr",
    ogLocale: "mr_IN",
  },
  {
    code: "ms",
    name: "Malay",
    native: "Bahasa Melayu",
    bcp47: "ms",
    hreflang: "ms",
    ogLocale: "ms_MY",
  },
  {
    code: "kn",
    name: "Kannada",
    native: "ಕನ್ನಡ",
    bcp47: "kn",
    hreflang: "kn",
    ogLocale: "kn_IN",
  },
  {
    code: "gu",
    name: "Gujarati",
    native: "ગુજરાતી",
    bcp47: "gu",
    hreflang: "gu",
    ogLocale: "gu_IN",
  },
  {
    code: "te",
    name: "Telugu",
    native: "తెలుగు",
    bcp47: "te",
    hreflang: "te",
    ogLocale: "te_IN",
  },
];

export const PALI_SCRIPT_LIST = [
  {
    code: "si",
    scriptId: "sinhala",
    name: "Sinhala",
    shortName: "Sinhala",
    native: "සිංහල",
    bcp47: "pi-Sinh",
  },
  {
    code: "hi",
    scriptId: "devanagari",
    name: "Devanagari / Hindi",
    shortName: "Devanagari",
    native: "देवनागरी",
    bcp47: "pi-Deva",
  },
  {
    code: "thai",
    scriptId: "thai",
    name: "Thai",
    shortName: "Thai",
    native: "ไทย",
    bcp47: "pi-Thai",
  },
  {
    code: "laos",
    scriptId: "laos",
    name: "Lao",
    shortName: "Lao",
    native: "ລາວ",
    bcp47: "pi-Laoo",
  },
  {
    code: "my",
    scriptId: "myanmar",
    name: "Myanmar / Burmese",
    shortName: "Myanmar",
    native: "မြန်မာ",
    bcp47: "pi-Mymr",
  },
  {
    code: "km",
    scriptId: "khmer",
    name: "Khmer",
    shortName: "Khmer",
    native: "ខ្មែរ",
    bcp47: "pi-Khmr",
  },
  {
    code: "beng",
    scriptId: "bengali",
    name: "Bengali",
    shortName: "Bengali",
    native: "বাংলা",
    bcp47: "pi-Beng",
  },
  {
    code: "gurm",
    scriptId: "gurmukhi",
    name: "Gurmukhi",
    shortName: "Gurmukhi",
    native: "ਗੁਰਮੁਖੀ",
    bcp47: "pi-Guru",
  },
  {
    code: "tham",
    scriptId: "taitham",
    name: "Tai Tham / Lanna",
    shortName: "Tai Tham",
    native: "ᨲ᩠ᩅᩫᨾᩮᩥᩬᨦ",
    bcp47: "pi-Lana",
  },
  {
    code: "guja",
    scriptId: "gujarati",
    name: "Gujarati",
    shortName: "Gujarati",
    native: "ગુજરાતી",
    bcp47: "pi-Gujr",
  },
  {
    code: "telu",
    scriptId: "telugu",
    name: "Telugu",
    shortName: "Telugu",
    native: "తెలుగు",
    bcp47: "pi-Telu",
  },
  {
    code: "kann",
    scriptId: "kannada",
    name: "Kannada",
    shortName: "Kannada",
    native: "ಕನ್ನಡ",
    bcp47: "pi-Knda",
  },
  {
    code: "mala",
    scriptId: "malayalam",
    name: "Malayalam",
    shortName: "Malayalam",
    native: "മലയാളം",
    bcp47: "pi-Mlym",
  },
  {
    code: "brah",
    scriptId: "brahmi",
    name: "Brahmi",
    shortName: "Brahmi",
    native: "𑀩𑁆𑀭𑀸𑀳𑁆𑀫𑀻",
    bcp47: "pi-Brah",
  },
  {
    code: "tibt",
    scriptId: "tibetan",
    name: "Tibetan",
    shortName: "Tibetan",
    native: "བོད་སྐད།",
    bcp47: "pi-Tibt",
  },
  {
    code: "cyrl",
    scriptId: "cyrillic",
    name: "Cyrillic",
    shortName: "Cyrillic",
    native: "кириллица",
    bcp47: "pi-Cyrl",
  },
];

export const ALL_SCHEMA_LANGUAGES = [
  "pi",
  "en",
  "vi",
  "my",
  "si",
  "zh",
  "th",
  "km",
  "lo",
  "ta",
  "hi",
  "id",
  "es",
  "fr",
  "de",
  "ja",
  "pt",
  "ru",
  "ko",
  "ne",
  "bn",
  "cs",
  "mr",
  "ms",
  "kn",
  "gu",
  "te",
];

const TRANSLATION_LANG_BY_CODE = new Map(
  TRANSLATION_LANGS.map((t) => [t.code, t]),
);
const PALI_SCRIPT_BY_CODE = new Map(PALI_SCRIPT_LIST.map((s) => [s.code, s]));
const PALI_SCRIPT_BY_ID = new Map(PALI_SCRIPT_LIST.map((s) => [s.scriptId, s]));

export function isValidTranslationLang(langCode) {
  return typeof langCode === "string" && TRANSLATION_LANG_BY_CODE.has(langCode);
}

export function getTranslationLangMeta(langCode) {
  if (!langCode || typeof langCode !== "string") return null;
  return TRANSLATION_LANG_BY_CODE.get(langCode) || null;
}

export function getPaliScriptMeta(scriptPrefixOrId) {
  if (!scriptPrefixOrId || typeof scriptPrefixOrId !== "string") return null;
  const key = scriptPrefixOrId.trim().toLowerCase();
  if (key === "roman" || key === "ro" || key === "latn") return null;
  return (
    PALI_SCRIPT_BY_CODE.get(key) ||
    PALI_SCRIPT_BY_ID.get(key) ||
    (SCRIPT_URL_PREFIXES[key]
      ? PALI_SCRIPT_BY_ID.get(SCRIPT_URL_PREFIXES[key])
      : null) ||
    null
  );
}

export function buildCanonicalPath({
  bookCode,
  scriptPrefix = null,
  translationLang = null,
  chapterNum = null,
} = {}) {
  if (!bookCode) return "/";
  const chapSeg =
    chapterNum && Number.isInteger(chapterNum) && chapterNum > 0
      ? `/${chapterNum}`
      : "";
  if (translationLang && isValidTranslationLang(translationLang)) {
    return `/translation/${translationLang}/${bookCode}${chapSeg}`;
  }
  const scMeta = scriptPrefix ? getPaliScriptMeta(scriptPrefix) : null;
  if (scMeta) {
    return `/book/${scMeta.code}.${bookCode}${chapSeg}`;
  }
  return `/book/${bookCode}${chapSeg}`;
}

/**
 * Build a strictly valid, deduplicated, bidirectional BCP-47 hreflang map
 * covering x-default, Roman Pāḷi (pi), all 16 non-Roman Pāḷi scripts (pi-Script),
 * and modern translations (with bn for Bengali `be` and my-MM for `my_nissaya`).
 * When `availableTranslationLangs` (Set/Array of lang codes) is provided, only
 * translation languages with actual content for that book/chapter are emitted so
 * hreflang stays strictly reciprocal and never points to untranslated noindex pages.
 */
export function buildAlternatesLanguages(
  bookCode,
  chapterNum = null,
  availableTranslationLangs = null,
) {
  if (!bookCode) return {};
  const chapSeg =
    chapterNum && Number.isInteger(chapterNum) && chapterNum > 0
      ? `/${chapterNum}`
      : "";
  const romanUrl = `${SITE_URL}/book/${bookCode}${chapSeg}`;
  const allowedLangs =
    availableTranslationLangs instanceof Set
      ? availableTranslationLangs
      : Array.isArray(availableTranslationLangs)
        ? new Set(availableTranslationLangs)
        : null;

  const languages = {
    "x-default": romanUrl,
    pi: romanUrl,
  };

  for (const sc of PALI_SCRIPT_LIST) {
    languages[sc.bcp47] = `${SITE_URL}/book/${sc.code}.${bookCode}${chapSeg}`;
  }

  for (const t of TRANSLATION_LANGS) {
    if (allowedLangs && !allowedLangs.has(t.code)) continue;
    if (!Object.prototype.hasOwnProperty.call(languages, t.hreflang)) {
      languages[t.hreflang] =
        `${SITE_URL}/translation/${t.code}/${bookCode}${chapSeg}`;
    }
  }

  return languages;
}

function cleanNavSegment(raw) {
  if (!raw) return "";
  return String(raw)
    .replace(/\s*\((?:Aṭṭhakathā|Ṭīkā|Mūla|Atthakatha|Tika|Mula)\)\s*/gi, " ")
    .replace(/\bAṅguttaranikāya\b/gi, "Aṅguttara Nikāya")
    .replace(/\bDīghanikāya\b/gi, "Dīgha Nikāya")
    .replace(/\bMajjhimanikāya\b/gi, "Majjhima Nikāya")
    .replace(/\bSaṃyuttanikāya\b/gi, "Saṃyutta Nikāya")
    .replace(/\bKhuddakanikāya\b/gi, "Khuddaka Nikāya")
    .replace(/\bVinayapiṭaka\b/gi, "Vinaya Piṭaka")
    .replace(/\bSuttapiṭaka\b/gi, "Sutta Piṭaka")
    .replace(/\bAbhidhammapiṭaka\b/gi, "Abhidhamma Piṭaka")
    .replace(/\s+/g, " ")
    .trim();
}

export function getBookLayerLabel(bookCode, entry) {
  const matn = String(entry?.matn || "").toLowerCase();
  const code = String(bookCode || "").toLowerCase();
  if (matn === "mula" || code.endsWith(".mul")) return "Mūla";
  if (matn === "atthakatha" || code.endsWith(".att")) return "Aṭṭhakathā";
  if (matn === "tika" || code.endsWith(".tik")) return "Ṭīkā";
  return "Añña";
}

export function extractBookOwnTitleAndContext(bookCode, entry) {
  const segments = String(entry?.longNavPath || "")
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean);

  const ownRaw =
    segments.length > 0
      ? segments[segments.length - 1]
      : entry?.title ||
        entry?.mat?.mula_title ||
        entry?.mat?.attha_title ||
        entry?.mat?.tika_title ||
        bookCode;

  const parentRaw =
    segments.length >= 2
      ? cleanNavSegment(segments[segments.length - 2])
      : cleanNavSegment(entry?.pitaka || "");

  const pitakaRaw =
    segments.length >= 2
      ? cleanNavSegment(segments[1])
      : cleanNavSegment(entry?.pitaka ? `${entry.pitaka} Piṭaka` : "");

  return {
    ownTitle: capitalizePali(ownRaw),
    parentLabel: parentRaw ? capitalizePali(parentRaw) : "",
    pitakaLabel: pitakaRaw ? capitalizePali(pitakaRaw) : "",
    layerLabel: getBookLayerLabel(bookCode, entry),
    segments,
  };
}

/**
 * Slice a UTF-16 string to at most `maxUnits` code units without ever splitting
 * a surrogate pair (important for astral scripts like Brahmi U+11000..U+1107F).
 */
function sliceUtf16Safe(str, maxUnits) {
  if (!str || str.length <= maxUnits) return str || "";
  let end = maxUnits;
  if (end > 0) {
    const code = str.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      end -= 1;
    }
  }
  return str.slice(0, end);
}

function trimPiece(str, maxUnits) {
  const norm = String(str || "")
    .replace(/\s+/g, " ")
    .trim();
  if (norm.length <= maxUnits) return norm;
  const cut = sliceUtf16Safe(norm, Math.max(1, maxUnits - 1));
  const lastSpace = cut.lastIndexOf(" ");
  const safe =
    lastSpace > Math.floor(maxUnits * 0.55) ? cut.slice(0, lastSpace) : cut;
  return `${safe.replace(/[,;:\-–\s]+$/, "")}…`;
}

function truncateDescription(text, maxLen = 160, minLen = 0) {
  const normalized = String(text || "")
    .replace(/\s+/g, " ")
    .trim();
  if (normalized.length <= maxLen) return normalized;
  const cut = sliceUtf16Safe(normalized, maxLen - 1);
  const lastSpace = cut.lastIndexOf(" ");
  const minSpaceFloor = minLen > 0 ? Math.max(90, minLen - 2) : 90;
  const safe = lastSpace >= minSpaceFloor ? cut.slice(0, lastSpace) : cut;
  return `${safe.replace(/[,;:\-–\s.]+$/, "")}.`;
}

function ensureDescriptionBounds(
  candidates,
  minLen = 135,
  maxLen = 160,
  customPaddings = null,
) {
  const normalized = candidates
    .filter(Boolean)
    .map((c) => String(c).replace(/\s+/g, " ").trim());

  const exact = normalized.find(
    (c) => c.length >= minLen && c.length <= maxLen,
  );
  if (exact) return exact;

  const paddings =
    Array.isArray(customPaddings) && customPaddings.length > 0
      ? customPaddings
      : [
          " Includes DPD dictionary, 387K+ bold definitions & Tipiṭaka Pāḷi search.",
          " Complete Chaṭṭha Saṅgāyana Tipiṭaka Pāḷi Canon on TipitakaPali.org.",
          " Explore Tipiṭaka Pāḷi Canon with DPD dictionary & fast search.",
          " On TipitakaPali.org.",
        ];

  // If any candidate is shorter than minLen, pad cleanly without exceeding maxLen
  const shortCands = normalized
    .filter((c) => c.length < minLen)
    .sort((a, b) => b.length - a.length);
  for (const shortCand of shortCands) {
    let padded = /[.。।။!?]$/.test(shortCand) ? shortCand : `${shortCand}.`;
    for (const pad of paddings) {
      if (padded.length >= minLen && padded.length <= maxLen) return padded;
      if (padded.length + pad.length <= maxLen) {
        padded += pad;
        if (padded.length >= minLen) return padded;
      }
    }
    if (padded.length < minLen) {
      const extended = truncateDescription(
        `${padded}${paddings[0]}`,
        maxLen,
        minLen,
      );
      if (extended.length >= minLen && extended.length <= maxLen) {
        return extended;
      }
    }
  }

  return truncateDescription(
    normalized[normalized.length - 1] || DEFAULT_SEO_DESCRIPTION,
    maxLen,
    minLen,
  );
}

const LOCALIZED_META_TEMPLATES = {
  en: {
    siteDesc: DEFAULT_SEO_DESCRIPTION,
    bookLong: (b, ctx, n, _c) => `Read ${b} (${ctx}, ${n} ch.) in English alongside original Pāḷi, DPD dictionary, 387K+ bold definitions & search.`,
    bookShort: (b, c, n) => `${b} (${c}, ${n} ch.) in English with original Pāḷi, DPD dictionary, 387K+ bold definitions & Tipiṭaka search.`,
    chapExcerpt: (ch, tot, ct, b, ex) => `Ch. ${ch}/${tot} ${ct} (${b}) in English: “${ex}” — Tipiṭaka Pāḷi & DPD.`,
    chapLong: (ch, tot, ct, b, ctx) => `Read Ch. ${ch}/${tot} (${ct}) of ${b} (${ctx}) in English alongside original Pāḷi, DPD dictionary & bold definitions.`,
    chapShort: (ch, tot, ct, b, c) => `Ch. ${ch}/${tot}: ${ct} — ${b} (${c}) in English with original Pāḷi, DPD dictionary & 387K+ bold definitions.`,
    paddings: [
      " Includes DPD dictionary, 387K+ bold definitions & Tipiṭaka search.",
      " Chaṭṭha Saṅgāyana Tipiṭaka Pāḷi Canon on TipitakaPali.org.",
      " With DPD dictionary & search.",
    ],
  },
  vi: {
    siteDesc: "Đọc trọn bộ 217 quyển Tam Tạng Pāḷi (Chaṭṭha Saṅgāyana Tipiṭaka) bằng 17 chữ viết, 27 bản dịch, từ điển DPD, 387K+ định nghĩa & tìm kiếm.",
    bookLong: (b, ctx, n, _c) => `Đọc ${b} (${ctx}, ${n} chương) bản dịch Tiếng Việt đối chiếu Pāḷi gốc, từ điển DPD & 387K+ định nghĩa chữ đậm.`,
    bookShort: (b, c, n) => `${b} (${c}, ${n} chương) — Tiếng Việt đối chiếu Pāḷi gốc, từ điển DPD & tìm kiếm toàn văn.`,
    chapExcerpt: (ch, tot, ct, b, ex) => `Chương ${ch}/${tot} ${ct} (${b}) Tiếng Việt: “${ex}”`,
    chapLong: (ch, tot, ct, b, ctx) => `Đọc Chương ${ch}/${tot} (${ct}) — ${b} (${ctx}) bản dịch Tiếng Việt đối chiếu Pāḷi gốc & từ điển DPD.`,
    chapShort: (ch, tot, ct, b, c) => `Chương ${ch}/${tot}: ${ct} — ${b} (${c}) Tiếng Việt, Pāḷi gốc & từ điển DPD.`,
    paddings: [
      " Đối chiếu Pāḷi gốc, từ điển DPD & 387K+ định nghĩa chữ đậm.",
      " Tam Tạng Thánh Điển Pāḷi trên TipitakaPali.org.",
      " Kèm từ điển DPD & tìm kiếm.",
    ],
  },
  my: {
    siteDesc: "ဆဋ္ဌသံဂါယနာတင် ပိဋကတ်သုံးပုံ ပါဠိတော် ၂၁၇ ကျမ်းကို အက္ခရာ ၁၇ မျိုး၊ ဘာသာပြန် ၂၇ မျိုး၊ DPD အဘိဓာန်၊ အနက်ဖွင့် ၃၈၇K+ ဖြင့် ဖတ်ရှုပါ။",
    bookLong: (b, ctx, n, _c) => `${b} (${ctx}၊ အခန်း ${n}) ကို မြန်မာဘာသာပြန်၊ မူရင်းပါဠိ၊ DPD အဘိဓာန်နှင့် ဖတ်ရှုပါ။`,
    bookShort: (b, c, n) => `${b} (${c}၊ အခန်း ${n}) — မြန်မာဘာသာပြန်၊ ပါဠိတော်နှင့် DPD အဘိဓာန်။`,
    chapExcerpt: (ch, tot, ct, b, ex) => `အခန်း ${ch}/${tot} ${ct} (${b}) မြန်မာဘာသာပြန်: “${ex}”`,
    chapLong: (ch, tot, ct, b, ctx) => `အခန်း ${ch}/${tot} (${ct}) — ${b} (${ctx}) မြန်မာဘာသာပြန်နှင့် မူရင်းပါဠိတော်၊ DPD အဘိဓာန်။`,
    chapShort: (ch, tot, ct, b, c) => `အခန်း ${ch}/${tot}: ${ct} — ${b} (${c}) မြန်မာဘာသာပြန်နှင့် DPD အဘိဓာန်။`,
    paddings: [
      " မူရင်းပါဠိ၊ DPD အဘိဓာန်နှင့် စာလုံးအနက်ဖွင့် ၃၈၇K+ ပါဝင်သည်။",
      " ဆဋ္ဌသံဂါယနာတင် တိပိဋက ပါဠိတော် TipitakaPali.org။",
    ],
  },
  my_nissaya: {
    siteDesc: "ဆဋ္ဌသံဂါယနာတင် ပိဋကတ်သုံးပုံ ပါဠိတော် ၂၁၇ ကျမ်းကို မြန်မာနိဿယ၊ အက္ခရာ ၁၇ မျိုး၊ DPD အဘိဓာန်၊ အနက်ဖွင့် ၃၈၇K+ ဖြင့် လေ့လာပါ။",
    bookLong: (b, ctx, n, _c) => `${b} (${ctx}၊ အခန်း ${n}) ကို မြန်မာနိဿယ အနက်၊ မူရင်းပါဠိ၊ DPD အဘိဓာန်နှင့် ဖတ်ရှုပါ။`,
    bookShort: (b, c, n) => `${b} (${c}၊ အခန်း ${n}) — မြန်မာနိဿယ၊ ပါဠိတော်နှင့် DPD အဘိဓာန်။`,
    chapExcerpt: (ch, tot, ct, b, ex) => `အခန်း ${ch}/${tot} ${ct} (${b}) မြန်မာနိဿယ: “${ex}”`,
    chapLong: (ch, tot, ct, b, ctx) => `အခန်း ${ch}/${tot} (${ct}) — ${b} (${ctx}) မြန်မာနိဿယနှင့် မူရင်းပါဠိတော်၊ DPD အဘိဓာန်။`,
    chapShort: (ch, tot, ct, b, c) => `အခန်း ${ch}/${tot}: ${ct} — ${b} (${c}) မြန်မာနိဿယနှင့် DPD အဘိဓာန်။`,
    paddings: [
      " မူရင်းပါဠိ၊ DPD အဘိဓာန်နှင့် စာလုံးအနက်ဖွင့် ၃၈၇K+ ပါဝင်သည်။",
      " ဆဋ္ဌသံဂါယနာတင် တိပိဋက ပါဠိတော် TipitakaPali.org။",
    ],
  },
  si: {
    siteDesc: "ඡට්ඨ සංගායනා ත්‍රිපිටක පාළි ග්‍රන්ථ 217 අක්ෂර 17 කින්, පරිවර්තන 27 කින්, DPD ශබ්දකෝෂය සහ අර්ථ දැක්වීම් 387K+ සමඟ කියවන්න.",
    bookLong: (b, ctx, n, _c) => `${b} (${ctx}, පරිච්ඡේද ${n}) සිංහල පරිවර්තනය, මුල් පාළි පෙළ සහ DPD ශබ්දකෝෂය සමඟ කියවන්න.`,
    bookShort: (b, c, n) => `${b} (${c}, පරිච්ඡේද ${n}) — සිංහල පරිවර්තනය, මුල් පාළි සහ DPD ශබ්දකෝෂය.`,
    chapExcerpt: (ch, tot, ct, b, ex) => `පරි. ${ch}/${tot} ${ct} (${b}) සිංහල: “${ex}”`,
    chapLong: (ch, tot, ct, b, ctx) => `${b} (${ctx}) හි ${ch}/${tot} පරිච්ඡේදය (${ct}) සිංහල පරිවර්තනය සහ මුල් පාළි සමඟ කියවන්න.`,
    chapShort: (ch, tot, ct, b, c) => `පරි. ${ch}/${tot}: ${ct} — ${b} (${c}) සිංහල පරිවර්තනය සහ DPD ශබ්දකෝෂය.`,
    paddings: [
      " මුල් පාළි, DPD ශබ්දකෝෂය සහ 387K+ අර්ථ දැක්වීම් ඇතුළත් වේ.",
      " TipitakaPali.org ඡට්ඨ සංගායනා ත්‍රිපිටකය.",
    ],
  },
  zh: {
    siteDesc: "免费在线阅读第六次结集巴利三藏217部经典，支持17种文字转写、27种现代译本、DPD巴利词典、387,000+条词义注释与全文检索。",
    bookLong: (b, ctx, n, _c) => `阅读《${b}》（${ctx}，共${n}章）现代中文译本，附巴利语原文、DPD词典与387K+词义注释。`,
    bookShort: (b, c, n) => `《${b}》（${c}，${n}章）中文译本，巴利语原文对照与DPD数字词典。`,
    chapExcerpt: (ch, tot, ct, b, ex) => `第${ch}/${tot}章 ${ct}（${b}）中文译本：“${ex}”`,
    chapLong: (ch, tot, ct, b, ctx) => `阅读《${b}》（${ctx}）第${ch}/${tot}章（${ct}）中文译本，对照巴利原文与DPD词典。`,
    chapShort: (ch, tot, ct, b, c) => `第${ch}/${tot}章：${ct} — ${b}（${c}）中文译本与DPD巴利词典。`,
    paddings: [
      " 附巴利语原文对照、DPD数字词典、387,000+条词义注释与全文检索功能。",
      " 第六次结集巴利三藏 TipitakaPali.org 免费在线阅读。",
    ],
  },
  th: {
    siteDesc: "อ่านพระไตรปิฎกบาลี 217 คัมภีร์ ฉบับฉัฏฐสังคายนา ครบ 17 อักษร 27 ภาษาแปล พจนานุกรม DPD และคำอธิบายศัพท์ 387,000+ คำ.",
    bookLong: (b, ctx, n, _c) => `อ่าน ${b} (${ctx}, ${n} บท) ฉบับแปลภาษาไทย เทียบเคียงบาลี พจนานุกรม DPD และคำอธิบายศัพท์ 387K+.`,
    bookShort: (b, c, n) => `${b} (${c}, ${n} บท) ภาษาไทย เทียบเคียงบาลี พร้อมพจนานุกรม DPD.`,
    chapExcerpt: (ch, tot, ct, b, ex) => `บทที่ ${ch}/${tot} ${ct} (${b}) ภาษาไทย: “${ex}”`,
    chapLong: (ch, tot, ct, b, ctx) => `อ่านบทที่ ${ch}/${tot} (${ct}) ของ ${b} (${ctx}) ภาษาไทย เทียบเคียงบาลีและพจนานุกรม DPD.`,
    chapShort: (ch, tot, ct, b, c) => `บทที่ ${ch}/${tot}: ${ct} — ${b} (${c}) ภาษาไทยและพจนานุกรม DPD.`,
    paddings: [
      " พร้อมข้อความบาลีเดิม พจนานุกรม DPD และคำอธิบายศัพท์ 387,000+ คำ.",
      " พระไตรปิฎกฉัฏฐสังคายนา TipitakaPali.org.",
    ],
  },
  km: {
    siteDesc: "អានព្រះត្រៃបិដកបាលី ២១៧ គម្ពីរ ជាអក្សរ ១៧ ប្រភេទ ការបកប្រែ ២៧ ភាសា វចនានុក្រម DPD និងការពន្យល់ពាក្យ ៣៨៧K+។",
    bookLong: (b, ctx, n, _c) => `អាន ${b} (${ctx}, ${n} ជំពូក) ជាភាសាខ្មែរ ជាមួយបាលីដើម និងវចនានុក្រម DPD។`,
    bookShort: (b, c, n) => `${b} (${c}, ${n} ជំពូក) ជាភាសាខ្មែរ បាលីដើម និងវចនានុក្រម DPD។`,
    chapExcerpt: (ch, tot, ct, b, ex) => `ជំពូក ${ch}/${tot} ${ct} (${b}) ភាសាខ្មែរ៖ “${ex}”`,
    chapLong: (ch, tot, ct, b, ctx) => `អានជំពូក ${ch}/${tot} (${ct}) នៃ ${b} (${ctx}) ជាភាសាខ្មែរ ជាមួយបាលីដើម និងវចនានុក្រម DPD។`,
    chapShort: (ch, tot, ct, b, c) => `ជំពូក ${ch}/${tot}៖ ${ct} — ${b} (${c}) ជាភាសាខ្មែរ និង DPD។`,
    paddings: [
      " រួមមានបាលីដើម វចនានុក្រម DPD និងការពន្យល់ពាក្យ ៣៨៧,០០០+។",
      " ព្រះត្រៃបិដកបាលី TipitakaPali.org។",
    ],
  },
  lo: {
    siteDesc: "ອ່ານພະໄຕປິດົກພາສາບາລີ 217 ຄຳພີ ໃນ 17 ຕົວອັກສອນ, ແປ 23 ພາສា, ວັດຈະນານຸກົມ DPD ແລະ ຄຳອະທິບາຍສັບ 387K+.",
    bookLong: (b, ctx, n, _c) => `ອ່ານ ${b} (${ctx}, ${n} ບົດ) ພາສາລາວ ພ້ອມບາລີເດີມ ແລະ ວັດຈະນານຸກົມ DPD.`,
    bookShort: (b, c, n) => `${b} (${c}, ${n} ບົດ) ພາສາລາວ ບາລີເດີມ ແລະ ວັດຈະນານຸກົມ DPD.`,
    chapExcerpt: (ch, tot, ct, b, ex) => `ບົດທີ ${ch}/${tot} ${ct} (${b}) ພາສາລາວ: “${ex}”`,
    chapLong: (ch, tot, ct, b, ctx) => `ອ່ານບົດທີ ${ch}/${tot} (${ct}) ຂອງ ${b} (${ctx}) ພາສາລາວ ພ້ອມບາລີເດີມ ແລະ ວັດຈະນານຸກົມ DPD.`,
    chapShort: (ch, tot, ct, b, c) => `ບົດທີ ${ch}/${tot}: ${ct} — ${b} (${c}) ພາສາລາວ ແລະ ວັດຈະນານຸກົມ DPD.`,
    paddings: [
      " ພ້ອມຂໍ້ຄວາມບາລີເດີມ ວັດຈະນານຸກົມ DPD ແລະ ຄຳອະທິບາຍສັບ 387K+.",
      " ພະໄຕປິດົກບາລີ TipitakaPali.org.",
    ],
  },
  ta: {
    siteDesc: "சட்ட சங்காயன பாலி திரிபிடகம் 217 நூல்களை 17 எழுத்துருக்கள், 27 மொழிபெயர்ப்புகள், DPD அகராதி மற்றும் 387K+ சொல் விளக்கங்களுடன் படிக்கவும்.",
    bookLong: (b, ctx, n, _c) => `${b} (${ctx}, ${n} அத்தியாயங்கள்) தமிழ் மொழிபெயர்ப்பில் மூல பாலி & DPD அகராதியுடன் படிக்கவும்.`,
    bookShort: (b, c, n) => `${b} (${c}, ${n} அத்தியாயங்கள்) தமிழ் மொழிபெயர்ப்பு, மூல பாலி & DPD அகராதி.`,
    chapExcerpt: (ch, tot, ct, b, ex) => `அத். ${ch}/${tot} ${ct} (${b}) தமிழ்: “${ex}”`,
    chapLong: (ch, tot, ct, b, ctx) => `${b} (${ctx}) அத்தியாயம் ${ch}/${tot} (${ct}) தமிழ் மொழிபெயர்ப்பில் மூல பாலி & DPD அகராதியுடன் படிக்கவும்.`,
    chapShort: (ch, tot, ct, b, c) => `அத். ${ch}/${tot}: ${ct} — ${b} (${c}) தமிழ் மொழிபெயர்ப்பு & DPD அகராதி.`,
    paddings: [
      " மூல பாலி, DPD அகராதி மற்றும் 387K+ சொல் விளக்கங்கள் அடங்கும்.",
      " TipitakaPali.org பாலி திரிபிடகம்.",
    ],
  },
  hi: {
    siteDesc: "छट्ठ संगायन पालि तिपिटक के 217 ग्रंथ 17 लिपियों, 27 अनुवादों, DPD शब्दकोश, 387K+ शब्द-व्याख्याओं व त्वरित खोज के साथ पढ़ें।",
    bookLong: (b, ctx, n, _c) => `${b} (${ctx}, ${n} अध्याय) हिन्दी अनुवाद में मूल पालि, DPD शब्दकोश व 387K+ व्याख्याओं के साथ पढ़ें।`,
    bookShort: (b, c, n) => `${b} (${c}, ${n} अध्याय) हिन्दी अनुवाद, मूल पालि एवं DPD शब्दकोश।`,
    chapExcerpt: (ch, tot, ct, b, ex) => `अध्याय ${ch}/${tot} ${ct} (${b}) हिन्दी: “${ex}”`,
    chapLong: (ch, tot, ct, b, ctx) => `${b} (${ctx}) का अध्याय ${ch}/${tot} (${ct}) हिन्दी अनुवाद में मूल पालि व DPD शब्दकोश के साथ पढ़ें।`,
    chapShort: (ch, tot, ct, b, c) => `अध्याय ${ch}/${tot}: ${ct} — ${b} (${c}) हिन्दी अनुवाद व DPD शब्दकोश।`,
    paddings: [
      " मूल पालि, DPD शब्दकोश व 387K+ शब्द-व्याख्याएँ शामिल हैं।",
      " TipitakaPali.org छट्ठ संगायन तिपिटक।",
    ],
  },
  id: {
    siteDesc: "Baca 217 kitab Chaṭṭha Saṅgāyana Tipiṭaka Pāḷi dalam 17 aksara, 27 terjemahan, kamus DPD, 387K+ definisi & pencarian cepat.",
    bookLong: (b, ctx, n, _c) => `Baca ${b} (${ctx}, ${n} bab) dalam Bahasa Indonesia beserta teks Pāḷi asli, kamus DPD & 387K+ definisi.`,
    bookShort: (b, c, n) => `${b} (${c}, ${n} bab) terjemahan Bahasa Indonesia, teks Pāḷi asli & kamus DPD.`,
    chapExcerpt: (ch, tot, ct, b, ex) => `Bab ${ch}/${tot} ${ct} (${b}) Indonesia: “${ex}”`,
    chapLong: (ch, tot, ct, b, ctx) => `Baca Bab ${ch}/${tot} (${ct}) dari ${b} (${ctx}) dalam Bahasa Indonesia beserta Pāḷi asli & kamus DPD.`,
    chapShort: (ch, tot, ct, b, c) => `Bab ${ch}/${tot}: ${ct} — ${b} (${c}) Bahasa Indonesia & kamus DPD.`,
    paddings: [
      " Dilengkapi teks Pāḷi asli, kamus DPD & 387K+ definisi.",
      " Kanon Tipiṭaka Pāḷi di TipitakaPali.org.",
    ],
  },
  es: {
    siteDesc: "Lee los 217 libros del Canon Pāḷi Chaṭṭha Saṅgāyana Tipiṭaka en 17 escrituras, 27 traducciones, diccionario DPD y 387K+ definiciones.",
    bookLong: (b, ctx, n, _c) => `Lee ${b} (${ctx}, ${n} cap.) en español junto al texto pāḷi original, diccionario DPD y 387K+ definiciones.`,
    bookShort: (b, c, n) => `${b} (${c}, ${n} cap.) en español con texto pāḷi original, diccionario DPD y búsqueda.`,
    chapExcerpt: (ch, tot, ct, b, ex) => `Cap. ${ch}/${tot} ${ct} (${b}) en español: “${ex}”`,
    chapLong: (ch, tot, ct, b, ctx) => `Lee el Cap. ${ch}/${tot} (${ct}) de ${b} (${ctx}) en español junto al pāḷi original y diccionario DPD.`,
    chapShort: (ch, tot, ct, b, c) => `Cap. ${ch}/${tot}: ${ct} — ${b} (${c}) en español con pāḷi original y DPD.`,
    paddings: [
      " Incluye texto pāḷi original, diccionario DPD y 387K+ definiciones.",
      " Canon Pāḷi Tipiṭaka en TipitakaPali.org.",
    ],
  },
  fr: {
    siteDesc: "Lisez les 217 livres du Canon Pāḷi Chaṭṭha Saṅgāyana Tipiṭaka en 17 écritures, 27 traductions, dictionnaire DPD et 387K+ définitions.",
    bookLong: (b, ctx, n, _c) => `Lisez ${b} (${ctx}, ${n} ch.) en français avec le texte pāḷi original, le dictionnaire DPD et 387K+ définitions.`,
    bookShort: (b, c, n) => `${b} (${c}, ${n} ch.) en français avec le texte pāḷi original et le dictionnaire DPD.`,
    chapExcerpt: (ch, tot, ct, b, ex) => `Ch. ${ch}/${tot} ${ct} (${b}) en français : « ${ex} »`,
    chapLong: (ch, tot, ct, b, ctx) => `Lisez le Ch. ${ch}/${tot} (${ct}) de ${b} (${ctx}) en français avec le pāḷi original et le dictionnaire DPD.`,
    chapShort: (ch, tot, ct, b, c) => `Ch. ${ch}/${tot} : ${ct} — ${b} (${c}) en français avec pāḷi original et DPD.`,
    paddings: [
      " Inclut texte pāḷi original, dictionnaire DPD et 387K+ définitions.",
      " Canon Pāḷi Tipiṭaka sur TipitakaPali.org.",
    ],
  },
  de: {
    siteDesc: "Lesen Sie alle 217 Bücher des Chaṭṭha Saṅgāyana Tipiṭaka Pāḷi-Kanons in 17 Schriften, 27 Übersetzungen, DPD-Wörterbuch & 387K+ Glossen.",
    bookLong: (b, ctx, n, _c) => `Lesen Sie ${b} (${ctx}, ${n} Kap.) auf Deutsch mit Pāḷi-Originaltext, DPD-Wörterbuch & 387K+ Definitionen.`,
    bookShort: (b, c, n) => `${b} (${c}, ${n} Kap.) auf Deutsch mit Pāḷi-Originaltext, DPD-Wörterbuch & Suche.`,
    chapExcerpt: (ch, tot, ct, b, ex) => `Kap. ${ch}/${tot} ${ct} (${b}) auf Deutsch: „${ex}“`,
    chapLong: (ch, tot, ct, b, ctx) => `Lesen Sie Kap. ${ch}/${tot} (${ct}) aus ${b} (${ctx}) auf Deutsch mit Pāḷi-Original & DPD-Wörterbuch.`,
    chapShort: (ch, tot, ct, b, c) => `Kap. ${ch}/${tot}: ${ct} — ${b} (${c}) auf Deutsch mit Pāḷi & DPD-Wörterbuch.`,
    paddings: [
      " Mit Pāḷi-Originaltext, DPD-Wörterbuch & 387K+ Definitionen.",
      " Chaṭṭha Saṅgāyana Tipiṭaka auf TipitakaPali.org.",
    ],
  },
  ja: {
    siteDesc: "第六結集パーリ三蔵全217巻を17種の文字、27言語の現代語訳、DPDパーリ語辞典、387,000+語義解説、高速全文検索で無料閲覧。",
    bookLong: (b, ctx, n, _c) => `『${b}』（${ctx}、全${n}章）の日本語訳をパーリ語原文・DPD辞典・387K+語義解説とともに読む。`,
    bookShort: (b, c, n) => `『${b}』（${c}、${n}章）日本語訳・パーリ語原文対照・DPDパーリ語辞典。`,
    chapExcerpt: (ch, tot, ct, b, ex) => `第${ch}/${tot}章 ${ct}（${b}）日本語訳：「${ex}」`,
    chapLong: (ch, tot, ct, b, ctx) => `『${b}』（${ctx}）第${ch}/${tot}章「${ct}」の日本語訳。パーリ語原文とDPD辞典に対応。`,
    chapShort: (ch, tot, ct, b, c) => `第${ch}/${tot}章：${ct} — ${b}（${c}）日本語訳・パーリ語原文・DPD辞典。`,
    paddings: [
      " パーリ語原文対照・DPD辞典・387,000+語義解説・全文検索に対応。",
      " 第六結集パーリ三蔵 TipitakaPali.org。",
    ],
  },
  pt: {
    siteDesc: "Leia os 217 livros do Cânone Pāḷi Chaṭṭha Saṅgāyana Tipiṭaka em 17 escritas, 27 traduções, dicionário DPD e 387K+ definições.",
    bookLong: (b, ctx, n, _c) => `Leia ${b} (${ctx}, ${n} cap.) em português com texto pāḷi original, dicionário DPD e 387K+ definições.`,
    bookShort: (b, c, n) => `${b} (${c}, ${n} cap.) em português com texto pāḷi original, dicionário DPD e busca.`,
    chapExcerpt: (ch, tot, ct, b, ex) => `Cap. ${ch}/${tot} ${ct} (${b}) em português: “${ex}”`,
    chapLong: (ch, tot, ct, b, ctx) => `Leia o Cap. ${ch}/${tot} (${ct}) de ${b} (${ctx}) em português com o pāḷi original e dicionário DPD.`,
    chapShort: (ch, tot, ct, b, c) => `Cap. ${ch}/${tot}: ${ct} — ${b} (${c}) em português com pāḷi original e DPD.`,
    paddings: [
      " Inclui texto pāḷi original, dicionário DPD e 387K+ definições.",
      " Cânone Pāḷi Tipiṭaka em TipitakaPali.org.",
    ],
  },
  ru: {
    siteDesc: "Читайте 217 книг Палийского канона Типитака в 17 письменностях, с 27 переводами, словарём DPD, 387K+ определениями и поиском.",
    bookLong: (b, ctx, n, _c) => `Читайте ${b} (${ctx}, ${n} гл.) на русском языке с оригиналом на пали, словарём DPD и 387K+ определениями.`,
    bookShort: (b, c, n) => `${b} (${c}, ${n} гл.) на русском языке с оригиналом на пали и словарём DPD.`,
    chapExcerpt: (ch, tot, ct, b, ex) => `Гл. ${ch}/${tot} ${ct} (${b}) на русском: «${ex}»`,
    chapLong: (ch, tot, ct, b, ctx) => `Читайте гл. ${ch}/${tot} (${ct}) из ${b} (${ctx}) на русском языке с оригиналом на пали и словарём DPD.`,
    chapShort: (ch, tot, ct, b, c) => `Гл. ${ch}/${tot}: ${ct} — ${b} (${c}) на русском с оригиналом на пали и DPD.`,
    paddings: [
      " Включает оригинал на пали, словарь DPD и 387K+ определений.",
      " Палийский канон Типитака на TipitakaPali.org.",
    ],
  },
  ko: {
    siteDesc: "제6차 결집 빠알리 삼장 217권을 17종 문자, 27개 현대어 번역, DPD 사전, 387,000+ 굵은 글씨 주석과 함께 무료 열람하세요.",
    bookLong: (b, ctx, n, _c) => `${b} (${ctx}, ${n}장) 한국어 번역을 빠알리어 원문, DPD 사전, 387K+ 주석과 함께 읽으세요.`,
    bookShort: (b, c, n) => `${b} (${c}, ${n}장) 한국어 번역, 빠알리어 원문 대역 및 DPD 사전.`,
    chapExcerpt: (ch, tot, ct, b, ex) => `${ch}/${tot}장 ${ct} (${b}) 한국어: “${ex}”`,
    chapLong: (ch, tot, ct, b, ctx) => `${b} (${ctx}) ${ch}/${tot}장 (${ct}) 한국어 번역 — 빠알리어 원문 및 DPD 사전과 함께 읽기.`,
    chapShort: (ch, tot, ct, b, c) => `${ch}/${tot}장: ${ct} — ${b} (${c}) 한국어 번역 및 DPD 사전.`,
    paddings: [
      " 빠알리어 원문 대역, DPD 사전 및 387,000+ 굵은 글씨 주석 포함.",
      " 제6차 결집 빠알리 삼장 TipitakaPali.org.",
    ],
  },
  ne: {
    siteDesc: "छट्ठ संगायन पालि तिपिटकका २१७ ग्रन्थ १७ लिपि, २७ अनुवाद, DPD शब्दकोश, ३८७K+ परिभाषा र खोजसहित निःशुल्क पढ्नुहोस्।",
    bookLong: (b, ctx, n, _c) => `${b} (${ctx}, ${n} अध्याय) नेपाली अनुवादमा मूल पालि, DPD शब्दकोश र ३८७K+ परिभाषासहित पढ्नुहोस्।`,
    bookShort: (b, c, n) => `${b} (${c}, ${n} अध्याय) नेपाली अनुवाद, मूल पालि र DPD शब्दकोश।`,
    chapExcerpt: (ch, tot, ct, b, ex) => `अध्याय ${ch}/${tot} ${ct} (${b}) नेपाली: “${ex}”`,
    chapLong: (ch, tot, ct, b, ctx) => `${b} (${ctx}) को अध्याय ${ch}/${tot} (${ct}) नेपाली अनुवादमा मूल पालि र DPD शब्दकोशसहित पढ्नुहोस्।`,
    chapShort: (ch, tot, ct, b, c) => `अध्याय ${ch}/${tot}: ${ct} — ${b} (${c}) नेपाली अनुवाद र DPD शब्दकोश।`,
    paddings: [
      " मूल पालि, DPD शब्दकोश र ३८७K+ परिभाषाहरू समावेश छन्।",
      " TipitakaPali.org छट्ठ संगायन तिपिटक।",
    ],
  },
  be: {
    siteDesc: "ছট্ঠ সঙ্গায়ন পালি ত্রিপিটকের ২১৭টি গ্রন্থ ১৭টি লিপি, ২৭টি অনুবাদ, DPD অভিধান ও ৩৮৭K+ ব্যাখ্যাসহ বিনামূল্যে পড়ুন।",
    bookLong: (b, ctx, n, _c) => `${b} (${ctx}, ${n} অধ্যায়) বাংলা অনুবাদে মূল পালি, DPD অভিধান ও ৩৮৭K+ ব্যাখ্যাসহ পড়ুন।`,
    bookShort: (b, c, n) => `${b} (${c}, ${n} অধ্যায়) বাংলা অনুবাদ, মূল পালি ও DPD অভিধান।`,
    chapExcerpt: (ch, tot, ct, b, ex) => `অধ্যায় ${ch}/${tot} ${ct} (${b}) বাংলা: “${ex}”`,
    chapLong: (ch, tot, ct, b, ctx) => `${b} (${ctx})-এর অধ্যায় ${ch}/${tot} (${ct}) বাংলা অনুবাদে মূল পালি ও DPD অভিধানসহ পড়ুন।`,
    chapShort: (ch, tot, ct, b, c) => `অধ্যায় ${ch}/${tot}: ${ct} — ${b} (${c}) বাংলা অনুবাদ ও DPD অভিধান।`,
    paddings: [
      " মূল পালি, DPD অভিধান ও ৩৮৭K+ ব্যাখ্যাসহ সম্পূর্ণ।",
      " TipitakaPali.org ছট্ঠ সঙ্গায়ন পালি ত্রিপিটক।",
    ],
  },
  cs: {
    siteDesc: "Čtěte 217 knih pálijského kánonu Chaṭṭha Saṅgāyana Tipiṭaka v 17 písmech, s 27 překlady, slovníkem DPD a 387K+ definicemi.",
    bookLong: (b, ctx, n, _c) => `Čtěte ${b} (${ctx}, ${n} kap.) v češtině spolu s originálním textem v pálí, slovníkem DPD a 387K+ definicemi.`,
    bookShort: (b, c, n) => `${b} (${c}, ${n} kap.) v češtině s originálním textem v pálí a slovníkem DPD.`,
    chapExcerpt: (ch, tot, ct, b, ex) => `Kap. ${ch}/${tot} ${ct} (${b}) česky: „${ex}“`,
    chapLong: (ch, tot, ct, b, ctx) => `Čtěte kap. ${ch}/${tot} (${ct}) z ${b} (${ctx}) v češtině spolu s originálem v pálí a slovníkem DPD.`,
    chapShort: (ch, tot, ct, b, c) => `Kap. ${ch}/${tot}: ${ct} — ${b} (${c}) česky s originálem v pálí a DPD.`,
    paddings: [
      " Včetně originálního textu v pálí, slovníku DPD a 387K+ definic.",
      " Pálijský kánon Tipiṭaka na TipitakaPali.org.",
    ],
  },
  mr: {
    siteDesc: "छट्ठ संगायन पालि तिपिटकाचे २१७ ग्रंथ १७ लिपी, २७ अनुवाद, DPD शब्दकोश, ३८७K+ परिभाषा व शोधासह मोफत वाचा.",
    bookLong: (b, ctx, n, _c) => `${b} (${ctx}, ${n} अध्याय) मराठी भाषांतरात मूळ पालि, DPD शब्दकोश व ३८७K+ परिभाषांसह वाचा.`,
    bookShort: (b, c, n) => `${b} (${c}, ${n} अध्याय) मराठी भाषांतर, मूळ पालि व DPD शब्दकोश.`,
    chapExcerpt: (ch, tot, ct, b, ex) => `अध्याय ${ch}/${tot} ${ct} (${b}) मराठी: “${ex}”`,
    chapLong: (ch, tot, ct, b, ctx) => `${b} (${ctx}) मधील अध्याय ${ch}/${tot} (${ct}) मराठी भाषांतरात मूळ पालि व DPD शब्दकोशासह वाचा.`,
    chapShort: (ch, tot, ct, b, c) => `अध्याय ${ch}/${tot}: ${ct} — ${b} (${c}) मराठी भाषांतर व DPD शब्दकोश.`,
    paddings: [
      " मूळ पालि, DPD शब्दकोश व ३८७K+ परिभाषांसह.",
      " TipitakaPali.org छट्ठ संगायन पालि तिपिटक.",
    ],
  },
  ms: {
    siteDesc: "Baca 217 kitab Chaṭṭha Saṅgāyana Tipiṭaka Pāḷi dalam 17 aksara, 27 terjemahan, kamus DPD, 387K+ definisi & carian pantas.",
    bookLong: (b, ctx, n, _c) => `Baca ${b} (${ctx}, ${n} bab) dalam Bahasa Melayu bersama teks Pāḷi asal, kamus DPD & 387K+ definisi.`,
    bookShort: (b, c, n) => `${b} (${c}, ${n} bab) terjemahan Bahasa Melayu, teks Pāḷi asal & kamus DPD.`,
    chapExcerpt: (ch, tot, ct, b, ex) => `Bab ${ch}/${tot} ${ct} (${b}) Bahasa Melayu: “${ex}”`,
    chapLong: (ch, tot, ct, b, ctx) => `Baca Bab ${ch}/${tot} (${ct}) daripada ${b} (${ctx}) dalam Bahasa Melayu dengan Pāḷi asal & kamus DPD.`,
    chapShort: (ch, tot, ct, b, c) => `Bab ${ch}/${tot}: ${ct} — ${b} (${c}) Bahasa Melayu & kamus DPD.`,
    paddings: [
      " Dilengkapi teks Pāḷi asal, kamus DPD & 387K+ definisi.",
      " Kanon Tipiṭaka Pāḷi di TipitakaPali.org.",
    ],
  },
  kn: {
    siteDesc: "ಛಟ್ಠ ಸಂಗಾಯನ ಪಾಳಿ ತಿಪಿಟಕದ 217 ಗ್ರಂಥಗಳನ್ನು 17 ಲಿಪಿಗಳು, 27 ಅನುವಾದಗಳು, DPD ನಿಘಂಟು ಮತ್ತು 387K+ ಅರ್ಥಗಳೊಂದಿಗೆ ಉಚಿತವಾಗಿ ಓದಿ.",
    bookLong: (b, ctx, n, _c) => `${b} (${ctx}, ${n} ಅಧ್ಯಾಯ) ಕನ್ನಡ ಅನುವಾದವನ್ನು ಮೂಲ ಪಾಳಿ, DPD ನಿಘಂಟು & 387K+ ಅರ್ಥಗಳೊಂದಿಗೆ ಓದಿ.`,
    bookShort: (b, c, n) => `${b} (${c}, ${n} ಅಧ್ಯಾಯ) ಕನ್ನಡ ಅನುವಾದ, ಮೂಲ ಪಾಳಿ & DPD ನಿಘಂಟು.`,
    chapExcerpt: (ch, tot, ct, b, ex) => `ಅಧ್ಯಾಯ ${ch}/${tot} ${ct} (${b}) ಕನ್ನಡ: “${ex}”`,
    chapLong: (ch, tot, ct, b, ctx) => `${b} (${ctx}) ಅಧ್ಯಾಯ ${ch}/${tot} (${ct}) ಕನ್ನಡ ಅನುವಾದವನ್ನು ಮೂಲ ಪಾಳಿ & DPD ನಿಘಂಟಿನೊಂದಿಗೆ ಓದಿ.`,
    chapShort: (ch, tot, ct, b, c) => `ಅಧ್ಯಾಯ ${ch}/${tot}: ${ct} — ${b} (${c}) ಕನ್ನಡ ಅನುವಾದ & DPD ನಿಘಂಟು.`,
    paddings: [
      " ಮೂಲ ಪಾಳಿ, DPD ನಿಘಂಟು ಮತ್ತು 387K+ ಪದಾರ್ಥಗಳನ್ನು ಒಳಗೊಂಡಿದೆ.",
      " TipitakaPali.org ಛಟ್ಠ ಸಂಗಾಯನ ಪಾಳಿ ತಿಪಿಟಕ.",
    ],
  },
  gu: {
    siteDesc: "છઠ્ઠ સંગાયન પાળિ તિપિટકના 217 ગ્રંથો 17 લિપિ, 27 અનુવાદ, DPD શબ્દકોશ, 387K+ અર્થો અને ઝડપી શોધ સાથે નિઃશુલ્ક વાંચો.",
    bookLong: (b, ctx, n, _c) => `${b} (${ctx}, ${n} અધ્યાય) ગુજરાતી અનુવાદમાં મૂળ પાળિ, DPD શબ્દકોશ અને 387K+ અર્થો સાથે વાંચો.`,
    bookShort: (b, c, n) => `${b} (${c}, ${n} અધ્યાય) ગુજરાતી અનુવાદ, મૂળ પાળિ અને DPD શબ્દકોશ.`,
    chapExcerpt: (ch, tot, ct, b, ex) => `અધ્યાય ${ch}/${tot} ${ct} (${b}) ગુજરાતી: “${ex}”`,
    chapLong: (ch, tot, ct, b, ctx) => `${b} (${ctx}) નો અધ્યાય ${ch}/${tot} (${ct}) ગુજરાતી અનુવાદમાં મૂળ પાળિ અને DPD શબ્દકોશ સાથે વાંચો.`,
    chapShort: (ch, tot, ct, b, c) => `અધ્યાય ${ch}/${tot}: ${ct} — ${b} (${c}) ગુજરાતી અનુવાદ અને DPD શબ્દકોશ.`,
    paddings: [
      " મૂળ પાળિ, DPD શબ્દકોશ અને 387K+ શબ્દાર્થો સહિત.",
      " TipitakaPali.org છઠ્ઠ સંગાયન પાળિ તિપિટક.",
    ],
  },
  te: {
    siteDesc: "ఛట్ఠ సంగీతి పాళీ తిపిటకంలోని 217 గ్రంథాలను 17 లిపులు, 27 అనువాదాలు, DPD నిఘంటువు మరియు 387K+ అర్థాలతో ఉచితంగా చదవండి.",
    bookLong: (b, ctx, n, _c) => `${b} (${ctx}, ${n} అధ్యాయాలు) తెలుగు అనువాదంలో మూల పాళీ, DPD నిఘంటువు & 387K+ అర్థాలతో చదవండి.`,
    bookShort: (b, c, n) => `${b} (${c}, ${n} అధ్యాయాలు) తెలుగు అనువాదం, మూల పాళీ & DPD నిఘంటువు.`,
    chapExcerpt: (ch, tot, ct, b, ex) => `అధ్యాయం ${ch}/${tot} ${ct} (${b}) తెలుగు: “${ex}”`,
    chapLong: (ch, tot, ct, b, ctx) => `${b} (${ctx}) అధ్యాయం ${ch}/${tot} (${ct}) తెలుగు అనువాదంలో మూల పాళీ & DPD నిఘంటువుతో చదవండి.`,
    chapShort: (ch, tot, ct, b, c) => `అధ్యాయం ${ch}/${tot}: ${ct} — ${b} (${c}) తెలుగు అనువాదం & DPD నిఘంటువు.`,
    paddings: [
      " మూల పాళీ, DPD నిఘంటువు మరియు 387K+ పదార్థాలతో సహా.",
      " TipitakaPali.org ఛట్ఠ సంగీతి పాళీ తిపిటకం.",
    ],
  },
};

export function getLocalizedSiteDescription(langCode = null) {
  if (langCode && LOCALIZED_META_TEMPLATES[langCode]?.siteDesc) {
    return LOCALIZED_META_TEMPLATES[langCode].siteDesc;
  }
  return DEFAULT_SEO_DESCRIPTION;
}

function cleanChapterTitle(rawTitle, chapterNum) {
  const trimmed = String(rawTitle || "")
    .trim()
    .replace(/\s+/g, " ");
  if (!trimmed) return `Chapter ${chapterNum}`;
  const stripped = trimmed.replace(/^\d+\.\s*/, "").trim();
  return capitalizePali(stripped || trimmed);
}

function formatLangLabel(langMeta) {
  if (!langMeta) return "";
  if (langMeta.code === "en") return "English Translation";
  if (langMeta.native.toLowerCase() === langMeta.name.toLowerCase()) {
    return `${langMeta.name} Translation`;
  }
  return `${langMeta.native} (${langMeta.name})`;
}

function foldForCompare(s) {
  return String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * Build guaranteed-unique, SEO-optimal title (>= 42 chars) and meta description
 * (110–160 chars) for any combination of:
 *   - bookCode (all 217 books in cst_books_catalog.json)
 *   - scriptId / scriptPrefix (Roman default or any of the 16 non-Roman Pāḷi scripts)
 *   - translationLang (any of the 27 modern translations)
 *   - chapterNum (optional 1-based chapter number, 1..chaptersForBook.length)
 */
export function buildBookSeoMetadata(
  bookCode,
  entry,
  chaptersForBook = [],
  scriptOrOptions = null,
) {
  let scriptId = null;
  let scriptPrefix = null;
  let translationLang = null;
  let chapterNum = null;
  let availableTranslationLangs = null;
  let excerpt = null;

  if (typeof scriptOrOptions === "string" && scriptOrOptions.trim()) {
    const sm = getPaliScriptMeta(scriptOrOptions);
    if (sm) {
      scriptId = sm.scriptId;
      scriptPrefix = sm.code;
    } else {
      scriptId = scriptOrOptions;
    }
  } else if (scriptOrOptions && typeof scriptOrOptions === "object") {
    const sm = getPaliScriptMeta(
      scriptOrOptions.scriptPrefix || scriptOrOptions.scriptId,
    );
    if (sm) {
      scriptId = sm.scriptId;
      scriptPrefix = sm.code;
    }
    if (
      scriptOrOptions.translationLang &&
      isValidTranslationLang(scriptOrOptions.translationLang)
    ) {
      translationLang = scriptOrOptions.translationLang;
      // Translation routes always use Roman Pāḷi metadata alongside the target language
      scriptId = null;
      scriptPrefix = null;
    }
    if (
      scriptOrOptions.chapterNum !== null &&
      scriptOrOptions.chapterNum !== undefined
    ) {
      const parsed = Number(scriptOrOptions.chapterNum);
      if (Number.isInteger(parsed) && parsed > 0) {
        chapterNum = parsed;
      }
    }
    if (
      scriptOrOptions.availableTranslationLangs instanceof Set ||
      Array.isArray(scriptOrOptions.availableTranslationLangs)
    ) {
      availableTranslationLangs = scriptOrOptions.availableTranslationLangs;
    }
    if (
      typeof scriptOrOptions.excerpt === "string" &&
      scriptOrOptions.excerpt.trim()
    ) {
      excerpt = scriptOrOptions.excerpt.replace(/\s+/g, " ").trim();
    }
  }

  const scriptMeta = scriptPrefix
    ? getPaliScriptMeta(scriptPrefix)
    : scriptId
      ? getPaliScriptMeta(scriptId)
      : null;
  const langMeta = translationLang
    ? getTranslationLangMeta(translationLang)
    : null;

  const { ownTitle, parentLabel, pitakaLabel, layerLabel } =
    extractBookOwnTitleAndContext(bookCode, entry);
  const englishCommonName = getCommonBookName(bookCode, null);
  const commonName = getCommonBookName(bookCode, langMeta?.code || null);

  const chapterList = Array.isArray(chaptersForBook) ? chaptersForBook : [];
  const chapCount = chapterList.length;
  const activeChapter =
    chapterNum && chapterNum <= chapCount ? chapterList[chapterNum - 1] : null;
  const romanChapterTitle = chapterNum
    ? cleanChapterTitle(activeChapter?.title, chapterNum)
    : "";

  const displayTitle = scriptMeta
    ? convertPaliScript(ownTitle, scriptMeta.scriptId)
    : ownTitle;
  const displayParent = parentLabel
    ? scriptMeta
      ? convertPaliScript(parentLabel, scriptMeta.scriptId)
      : parentLabel
    : "";
  const displayChapterTitle = romanChapterTitle
    ? scriptMeta
      ? convertPaliScript(romanChapterTitle, scriptMeta.scriptId)
      : romanChapterTitle
    : "";
  const brandSuffix = scriptMeta
    ? convertPaliScript("Tipiṭaka Pāḷi", scriptMeta.scriptId)
    : "Tipiṭaka Pāḷi";

  const hasDistinctParent =
    Boolean(displayParent) &&
    displayParent.toLowerCase() !== displayTitle.toLowerCase();

  const contextParen = hasDistinctParent ? displayParent : layerLabel;
  const romanContextParen =
    parentLabel && parentLabel.toLowerCase() !== ownTitle.toLowerCase()
      ? parentLabel
      : layerLabel;

  const ownFolded = foldForCompare(ownTitle);
  const contextFolded = foldForCompare(romanContextParen);
  const commonFolded = foldForCompare(commonName);
  const showCommonInTitle =
    Boolean(commonName) &&
    commonFolded.length > 0 &&
    !ownFolded.includes(commonFolded) &&
    !contextFolded.includes(commonFolded);

  let title = "";

  if (langMeta) {
    const langDisplay = formatLangLabel(langMeta);
    if (chapterNum) {
      title = `Ch. ${chapterNum}: ${romanChapterTitle} — ${ownTitle} (${romanContextParen}) — ${langDisplay} | Tipiṭaka Pāḷi`;
    } else {
      const bookHead = showCommonInTitle
        ? `${commonName} — ${ownTitle} (${romanContextParen})`
        : `${ownTitle} (${romanContextParen})`;
      title = `${bookHead} — ${langDisplay} | Tipiṭaka Pāḷi`;
      if (title.length < 42) {
        title = `${bookHead} — ${langDisplay} & Pāḷi Canon | Tipiṭaka Pāḷi`;
      }
    }
  } else if (scriptMeta) {
    if (chapterNum) {
      title = `Ch. ${chapterNum}: ${displayChapterTitle} — ${displayTitle} (${contextParen}) — ${scriptMeta.shortName} Pāḷi | ${brandSuffix}`;
    } else {
      title = `${displayTitle} (${contextParen}) — ${scriptMeta.shortName} Pāḷi Script | ${brandSuffix}`;
      if (title.length < 42) {
        title = `${displayTitle} (${contextParen}) — Pāḷi in ${scriptMeta.shortName} (${scriptMeta.native}) | ${brandSuffix}`;
      }
    }
  } else {
    if (chapterNum) {
      title = `Ch. ${chapterNum}: ${romanChapterTitle} — ${ownTitle} (${romanContextParen}) | Tipiṭaka Pāḷi`;
    } else {
      const base = hasDistinctParent
        ? `${displayTitle} (${displayParent})`
        : `${displayTitle} (${layerLabel})`;
      title = showCommonInTitle
        ? `${commonName} — ${base} | ${brandSuffix}`
        : `${base} | ${brandSuffix}`;
      if (title.length < 42) {
        title = showCommonInTitle
          ? `${commonName} — ${base} — Pāḷi Canon & Translations | ${brandSuffix}`
          : `${base} — Pāḷi Canon & Translations | ${brandSuffix}`;
      }
    }
  }

  // Final safety floor for Bing (>= 42 chars)
  if (title.length < 42) {
    title = `${title} — Chaṭṭha Saṅgāyana Canon`;
  }

  // Build guaranteed-unique description in [110, 160] chars
  let description = "";
  const chapWord = chapCount === 1 ? "chapter" : "chapters";
  const cleanBookLabel = showCommonInTitle
    ? `${commonName} (${ownTitle})`
    : ownTitle;

  if (chapterNum) {
    const chTag =
      chapCount > 0 ? `Ch. ${chapterNum}/${chapCount}` : `Ch. ${chapterNum}`;
    if (langMeta) {
      const tmpl =
        LOCALIZED_META_TEMPLATES[langMeta.code] || LOCALIZED_META_TEMPLATES.en;
      const tot = chapCount > 0 ? chapCount : chapterNum;
      const candidates = [];
      if (excerpt) {
        candidates.push(
          tmpl.chapExcerpt(
            chapterNum,
            tot,
            trimPiece(romanChapterTitle, 26),
            trimPiece(ownTitle, 20),
            trimPiece(excerpt, 72),
          ),
        );
      }
      candidates.push(
        tmpl.chapLong(
          chapterNum,
          tot,
          romanChapterTitle,
          ownTitle,
          romanContextParen,
        ),
        tmpl.chapLong(
          chapterNum,
          tot,
          trimPiece(romanChapterTitle, 28),
          trimPiece(ownTitle, 24),
          romanContextParen,
        ),
        tmpl.chapShort(
          chapterNum,
          tot,
          trimPiece(romanChapterTitle, 24),
          trimPiece(ownTitle, 22),
          bookCode,
        ),
      );
      description = ensureDescriptionBounds(
        candidates,
        135,
        160,
        tmpl.paddings,
      );
    } else if (scriptMeta) {
      const scLabel = `${scriptMeta.shortName} Pāḷi`;
      const candidates = [];
      if (excerpt) {
        candidates.push(
          `${chTag} ${trimPiece(displayChapterTitle, 24)} (${trimPiece(displayTitle, 20)}) in ${scLabel}: “${trimPiece(excerpt, 64)}”`,
        );
      }
      candidates.push(
        `Read ${chTag} (${displayChapterTitle}) of ${displayTitle} (${contextParen}) in ${scLabel} script (${scriptMeta.native}) with 27 translations & DPD dictionary.`,
        `Read ${chTag} (${trimPiece(displayChapterTitle, 28)}) of ${trimPiece(displayTitle, 26)} (${bookCode}) in ${scLabel} script with 27 modern translations & DPD.`,
        `${chTag} (${bookCode}) ${trimPiece(displayChapterTitle, 24)} — ${trimPiece(displayTitle, 24)} in ${scLabel} script with 27 translations & DPD dictionary.`,
        `${chTag} (${bookCode}) in ${scriptMeta.shortName} Pāḷi script: ${trimPiece(romanChapterTitle, 26)} — ${trimPiece(ownTitle, 24)} with 27 translations & DPD.`,
      );
      description = ensureDescriptionBounds(candidates, 135, 160);
    } else {
      const candidates = [];
      if (excerpt) {
        candidates.push(
          `${chTag} ${trimPiece(romanChapterTitle, 26)} (${trimPiece(ownTitle, 20)}) in Pāḷi: “${trimPiece(excerpt, 68)}”`,
        );
      }
      candidates.push(
        `Read ${chTag} (${romanChapterTitle}) of ${ownTitle} (${romanContextParen}, ${layerLabel}) in original Pāḷi with 27 translations & DPD dictionary.`,
        `Read ${chTag} (${trimPiece(romanChapterTitle, 32)}) of ${trimPiece(ownTitle, 28)} (${romanContextParen}) in Pāḷi with 27 translations, DPD & bold definitions.`,
        `${chTag}: ${trimPiece(romanChapterTitle, 28)} — ${trimPiece(ownTitle, 26)} (${bookCode}) in original Pāḷi with 27 translations & DPD dictionary.`,
        `${chTag} (${bookCode}) ${trimPiece(romanChapterTitle, 26)} of ${trimPiece(ownTitle, 24)} in Pāḷi (17 scripts) with 27 translations & DPD.`,
      );
      description = ensureDescriptionBounds(candidates, 135, 160);
    }
  } else {
    // Book-level description (Roman, Script, or Translation)
    const ownLower = ownTitle.toLowerCase();
    const sampleChapters = [];
    for (const ch of chapterList) {
      const cleanedCh = ch?.title
        ? capitalizePali(
            String(ch.title)
              .trim()
              .replace(/^\d+\.\s*/, "")
              .replace(/\s+/g, " "),
          )
        : "";
      if (!cleanedCh) continue;
      const tLow = cleanedCh.toLowerCase();
      if (
        tLow === ownLower ||
        tLow === "ganthārambhakathā" ||
        tLow === "namo tassa"
      )
        continue;
      if (!sampleChapters.includes(cleanedCh)) {
        sampleChapters.push(cleanedCh);
      }
      if (sampleChapters.length >= 2) break;
    }

    const contextPart = hasDistinctParent
      ? `${displayParent}, ${layerLabel}`
      : layerLabel;
    const romanContextPart =
      parentLabel && parentLabel.toLowerCase() !== ownTitle.toLowerCase()
        ? `${parentLabel}, ${layerLabel}`
        : layerLabel;

    if (langMeta) {
      const tmpl =
        LOCALIZED_META_TEMPLATES[langMeta.code] || LOCALIZED_META_TEMPLATES.en;
      const candidates = [
        tmpl.bookLong(cleanBookLabel, romanContextPart, chapCount, bookCode),
        tmpl.bookLong(
          trimPiece(cleanBookLabel, 34),
          romanContextPart,
          chapCount,
          bookCode,
        ),
        tmpl.bookShort(trimPiece(ownTitle, 28), bookCode, chapCount),
      ];
      description = ensureDescriptionBounds(
        candidates,
        135,
        160,
        tmpl.paddings,
      );
    } else if (scriptMeta) {
      const scLabel = `${scriptMeta.shortName} Pāḷi`;
      const candidates = [
        `Read ${displayTitle} (${contextPart}, ${chapCount} ${chapWord}) in ${scLabel} script (${scriptMeta.native}) with 27 modern translations, DPD & bold definitions.`,
        `Read ${trimPiece(displayTitle, 32)} (${bookCode}, ${chapCount} ${chapWord}) in ${scLabel} script with 27 modern translations & DPD dictionary.`,
        `${trimPiece(displayTitle, 28)} (${bookCode}) — ${trimPiece(ownTitle, 24)} in ${scLabel} script with 27 translations & DPD dictionary.`,
        `${ownTitle} (${romanContextPart}, ${bookCode}) in ${scriptMeta.shortName} Pāḷi script with 27 translations & DPD dictionary.`,
      ];
      description = ensureDescriptionBounds(candidates, 135, 160);
    } else {
      const candidates = [];
      if (chapCount > 1 && sampleChapters.length >= 2) {
        candidates.push(
          `Read ${cleanBookLabel} (${contextPart}; ${chapCount} ${chapWord} incl. ${sampleChapters[0]}, ${sampleChapters[1]}) in Pāḷi with 27 translations & DPD.`,
        );
      }
      if (chapCount > 1 && sampleChapters.length >= 1) {
        candidates.push(
          `Read ${cleanBookLabel} (${contextPart}; ${chapCount} ${chapWord} incl. ${sampleChapters[0]}) in Pāḷi (17 scripts) with 27 translations & DPD dictionary.`,
        );
        candidates.push(
          `Read ${cleanBookLabel} (${contextPart}; ${chapCount} ${chapWord}, ${sampleChapters[0]}) in Pāḷi with 27 translations & DPD.`,
        );
      }
      if (chapCount > 1) {
        candidates.push(
          `Read ${cleanBookLabel} (${contextPart}, ${chapCount} ${chapWord}) in Pāḷi (17 scripts) with 27 modern translations, DPD dictionary & bold definitions.`,
        );
        candidates.push(
          `Read ${cleanBookLabel} (${contextPart}, ${chapCount} ${chapWord}) in Pāḷi with 27 modern translations & DPD dictionary.`,
        );
      } else {
        candidates.push(
          `Read ${cleanBookLabel} (${contextPart}, ${bookCode}) in Pāḷi (17 scripts) with 27 modern translations, DPD dictionary & bold definitions.`,
        );
        candidates.push(
          `Read ${cleanBookLabel} (${contextPart}, ${bookCode}) in Pāḷi with 27 modern translations & DPD dictionary.`,
        );
      }
      description = ensureDescriptionBounds(candidates);
    }
  }

  const canonicalPath = buildCanonicalPath({
    bookCode,
    scriptPrefix: scriptMeta?.code || null,
    translationLang: langMeta?.code || null,
    chapterNum,
  });
  const canonicalUrl = `${SITE_URL}${canonicalPath}`;
  const alternatesLanguages = buildAlternatesLanguages(
    bookCode,
    chapterNum,
    availableTranslationLangs,
  );

  const inLanguage = langMeta
    ? langMeta.bcp47
    : scriptMeta
      ? scriptMeta.bcp47
      : "pi";
  const ogLocale = langMeta ? langMeta.ogLocale : "pi_IN";

  const keywords = Array.from(
    new Set(
      [
        commonName,
        englishCommonName,
        ownTitle,
        displayTitle,
        romanChapterTitle,
        displayChapterTitle,
        bookCode,
        parentLabel,
        pitakaLabel,
        layerLabel,
        scriptMeta ? `${ownTitle} ${scriptMeta.shortName}` : null,
        scriptMeta ? scriptMeta.native : null,
        langMeta ? `${ownTitle} ${langMeta.name} translation` : null,
        langMeta ? `${ownTitle} ${langMeta.native}` : null,
        `${ownTitle} Pali`,
        `${ownTitle} translation`,
        "Chaṭṭha Saṅgāyana Tipiṭaka",
        "Tipitaka Pali",
        "Pali Canon",
        "Theravada",
        "Digital Pali Dictionary",
      ].filter(Boolean),
    ),
  );

  return {
    title,
    description,
    canonicalPath,
    canonicalUrl,
    alternatesLanguages,
    inLanguage,
    ogLocale,
    commonName,
    englishCommonName,
    bookTitle: ownTitle,
    displayTitle,
    chapterNum,
    chapterTitle: romanChapterTitle,
    displayChapterTitle,
    parentLabel,
    displayParent,
    pitakaLabel,
    layerLabel,
    scriptMeta,
    langMeta,
    keywords,
    chapterCount: chapCount,
  };
}

function toAnchorSlug(s) {
  return String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Build accurate Book or Chapter JSON-LD plus unique-URL BreadcrumbList JSON-LD
 * matching the page's canonical URL, language/script, and chapter hierarchy.
 */
export function buildPageJsonLd(
  bookCode,
  entry,
  chaptersForBook = [],
  seo = null,
) {
  if (!entry || !seo) {
    return { primaryJsonLd: null, breadcrumbJsonLd: null };
  }

  const chapterList = Array.isArray(chaptersForBook) ? chaptersForBook : [];
  const bookCanonicalPath = buildCanonicalPath({
    bookCode,
    scriptPrefix: seo.scriptMeta?.code || null,
    translationLang: seo.langMeta?.code || null,
    chapterNum: null,
  });
  const bookCanonicalUrl = `${SITE_URL}${bookCanonicalPath}`;

  let primaryJsonLd;
  if (seo.chapterNum) {
    primaryJsonLd = {
      "@context": "https://schema.org",
      "@type": "Chapter",
      "@id": `${seo.canonicalUrl}#chapter`,
      name: seo.displayChapterTitle || `Chapter ${seo.chapterNum}`,
      headline: seo.title,
      description: seo.description,
      position: seo.chapterNum,
      identifier: `${bookCode}#c${seo.chapterNum}`,
      inLanguage: seo.inLanguage,
      isAccessibleForFree: true,
      license: "https://creativecommons.org/licenses/by-nc-sa/3.0/",
      url: seo.canonicalUrl,
      isPartOf: {
        "@type": "Book",
        "@id": `${bookCanonicalUrl}#book`,
        name: seo.displayTitle,
        url: bookCanonicalUrl,
        inLanguage: seo.inLanguage,
      },
      ...(seo.langMeta
        ? {
            translationOfWork: {
              "@type": "Chapter",
              "@id": `${SITE_URL}/book/${bookCode}/${seo.chapterNum}#chapter`,
              name: seo.chapterTitle || `Chapter ${seo.chapterNum}`,
              url: `${SITE_URL}/book/${bookCode}/${seo.chapterNum}`,
              inLanguage: "pi",
            },
          }
        : {}),
    };
  } else {
    primaryJsonLd = {
      "@context": "https://schema.org",
      "@type": "Book",
      "@id": `${seo.canonicalUrl}#book`,
      name: seo.displayTitle,
      headline: seo.title,
      description: seo.description,
      identifier: bookCode,
      inLanguage: seo.inLanguage,
      isAccessibleForFree: true,
      license: "https://creativecommons.org/licenses/by-nc-sa/3.0/",
      url: seo.canonicalUrl,
      genre: seo.parentLabel || entry.pitaka || "Buddhism",
      isPartOf: {
        "@type": "BookSeries",
        name: "Chaṭṭha Saṅgāyana Tipiṭaka Pāḷi",
        url: `${SITE_URL}/`,
      },
      ...(seo.langMeta
        ? {
            translationOfWork: {
              "@type": "Book",
              "@id": `${SITE_URL}/book/${bookCode}#book`,
              name: seo.bookTitle,
              url: `${SITE_URL}/book/${bookCode}`,
              inLanguage: "pi",
            },
          }
        : {}),
      about: [
        { "@type": "Thing", name: "Buddhism" },
        { "@type": "Thing", name: "Theravada" },
        { "@type": "Thing", name: "Pali Canon" },
        ...(seo.parentLabel
          ? [{ "@type": "Thing", name: seo.parentLabel }]
          : []),
      ],
      ...(chapterList.length > 0
        ? {
            hasPart: chapterList.slice(0, 50).map((ch, idx) => {
              const chNum = idx + 1;
              const chName = cleanChapterTitle(ch.title, chNum);
              const chDisplay = seo.scriptMeta
                ? convertPaliScript(chName, seo.scriptMeta.scriptId)
                : chName;
              const chPath = buildCanonicalPath({
                bookCode,
                scriptPrefix: seo.scriptMeta?.code || null,
                translationLang: seo.langMeta?.code || null,
                chapterNum: chNum,
              });
              return {
                "@type": "Chapter",
                position: chNum,
                name: chDisplay,
                url: `${SITE_URL}${chPath}`,
              };
            }),
          }
        : {}),
    };
  }

  const breadcrumbItems = [
    {
      "@type": "ListItem",
      position: 1,
      name: "Home",
      item: `${SITE_URL}/`,
    },
  ];
  const seenBreadcrumbUrls = new Set([`${SITE_URL}/`]);

  const pushBreadcrumb = (name, itemUrl) => {
    if (!name || !itemUrl || seenBreadcrumbUrls.has(itemUrl)) return;
    seenBreadcrumbUrls.add(itemUrl);
    breadcrumbItems.push({
      "@type": "ListItem",
      position: breadcrumbItems.length + 1,
      name,
      item: itemUrl,
    });
  };

  if (seo.langMeta) {
    pushBreadcrumb(
      `${seo.langMeta.native} (${seo.langMeta.name})`,
      `${SITE_URL}/canon/${seo.langMeta.code}`,
    );
  } else {
    pushBreadcrumb("Pāḷi Canon", `${SITE_URL}/canon`);
  }
  if (seo.pitakaLabel) {
    pushBreadcrumb(
      seo.pitakaLabel,
      `${SITE_URL}/canon#pitaka-${toAnchorSlug(seo.pitakaLabel)}`,
    );
  }
  if (seo.parentLabel && seo.parentLabel !== seo.pitakaLabel) {
    pushBreadcrumb(
      seo.parentLabel,
      `${SITE_URL}/canon#collection-${toAnchorSlug(seo.parentLabel)}`,
    );
  }
  if (seo.scriptMeta) {
    pushBreadcrumb(
      `${seo.scriptMeta.shortName} Script`,
      `${SITE_URL}/canon#script-${seo.scriptMeta.code}`,
    );
  }
  pushBreadcrumb(seo.displayTitle, bookCanonicalUrl);
  if (seo.chapterNum) {
    pushBreadcrumb(
      seo.displayChapterTitle || `Chapter ${seo.chapterNum}`,
      seo.canonicalUrl,
    );
  }

  const breadcrumbJsonLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: breadcrumbItems,
  };

  return { primaryJsonLd, breadcrumbJsonLd };
}
