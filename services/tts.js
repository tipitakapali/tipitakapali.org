'use client';

// Web-first Text-to-Speech helpers (browser SpeechSynthesis).
// Reads translation layers from the rendered reader DOM so speech follows
// exactly the visible layer stack order. No server audio, no native bridge v1.

export const TTS_LANG_ID_TO_CODE = {
  english: 'en',
  vietnamese: 'vi',
  myanmar: 'my',
  my_nissaya: 'my_nissaya',
  sinhala: 'si',
  chinese: 'zh',
  khmer: 'km',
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
  spanish: 'es',
  french: 'fr',
  portuguese: 'pt',
  russian: 'ru',
  czech: 'cs',
  marathi: 'mr',
  malay: 'ms',
  kannada: 'kn',
  gujarati: 'gu',
  telugu: 'te',
};

export const TTS_LANG_ID_TO_BCP47 = {
  english: 'en-US',
  vietnamese: 'vi-VN',
  myanmar: 'my-MM',
  my_nissaya: 'my-MM',
  sinhala: 'si-LK',
  chinese: 'zh-CN',
  khmer: 'km-KH',
  thai: 'th-TH',
  lao: 'lo-LA',
  tamil: 'ta-IN',
  hindi: 'hi-IN',
  german: 'de-DE',
  japanese: 'ja-JP',
  korean: 'ko-KR',
  indonesian: 'id-ID',
  nepali: 'ne-NP',
  bengali: 'bn-BD',
  spanish: 'es-ES',
  french: 'fr-FR',
  portuguese: 'pt-PT',
  russian: 'ru-RU',
  czech: 'cs-CZ',
  marathi: 'mr-IN',
  malay: 'ms-MY',
  kannada: 'kn-IN',
  gujarati: 'gu-IN',
  telugu: 'te-IN',
};

export const TTS_LANG_LABEL = {
  english: 'English',
  vietnamese: 'Tiếng Việt',
  myanmar: 'မြန်မာ',
  my_nissaya: 'နိဿယ',
  sinhala: 'සිංහල',
  chinese: '中文',
  khmer: 'ខ្មែរ',
  thai: 'ไทย',
  lao: 'ລາວ',
  tamil: 'தமிழ்',
  hindi: 'हिन्दी',
  german: 'Deutsch',
  japanese: '日本語',
  korean: '한국어',
  indonesian: 'Bahasa Indonesia',
  nepali: 'नेपाली',
  bengali: 'বাংলা',
  spanish: 'Español',
  french: 'Français',
  portuguese: 'Português',
  russian: 'Русский',
  czech: 'Čeština',
  marathi: 'मराठी',
  malay: 'Bahasa Melayu',
  kannada: 'ಕನ್ನಡ',
  gujarati: 'ગુજરાતી',
  telugu: 'తెలుగు',
};

export const TTS_LANG_FLAG = {
  english: '🇬🇧',
  vietnamese: '🇻🇳',
  myanmar: '🇲🇲',
  my_nissaya: '🇲🇲',
  sinhala: '🇱🇰',
  chinese: '🇨🇳',
  khmer: '🇰🇭',
  thai: '🇹🇭',
  lao: '🇱🇦',
  tamil: '🇮🇳',
  hindi: '🇮🇳',
  german: '🇩🇪',
  japanese: '🇯🇵',
  korean: '🇰🇷',
  indonesian: '🇮🇩',
  nepali: '🇳🇵',
  bengali: '🇧🇩',
  spanish: '🇪🇸',
  french: '🇫🇷',
  portuguese: '🇵🇹',
  russian: '🇷🇺',
  czech: '🇨🇿',
  marathi: '🇮🇳',
  malay: '🇲🇾',
  kannada: '🇮🇳',
  gujarati: '🇮🇳',
  telugu: '🇮🇳',
};

export function hasNativeFlutterTts() {
  return (
    typeof window !== 'undefined' &&
    Boolean(window.flutter_inappwebview?.callHandler) &&
    Boolean(window.__tipitakaNativeTtsAvailable)
  );
}

export async function callNativeTts(handlerName, payload = undefined) {
  if (typeof window === 'undefined') return null;
  const callHandler = window.flutter_inappwebview?.callHandler;
  if (typeof callHandler !== 'function') return null;
  return payload === undefined ? callHandler(handlerName) : callHandler(handlerName, payload);
}

export function isTtsSupported() {
  if (hasNativeFlutterTts()) return true;
  return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
}

export function isAndroidChrome() {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /Android/i.test(ua) && /Chrome|CriOS/i.test(ua);
}

// Chrome on Android returns [] from getVoices() until voiceschanged fires.
// Wait for real voices (with timeout) before starting, otherwise utterances
// with no usable voice end instantly and the queue skips silently para by para.
export function ensureTtsVoices(timeoutMs = 2500) {
  return new Promise((resolve) => {
    if (!isTtsSupported()) return resolve([]);
    const first = getTtsVoices();
    if (first.length > 0) return resolve(first);
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve(getTtsVoices());
    };
    try {
      const prev = window.speechSynthesis.onvoiceschanged;
      window.speechSynthesis.onvoiceschanged = () => {
        try {
          if (typeof prev === 'function') prev();
        } catch {}
        finish();
      };
    } catch {}
    setTimeout(finish, timeoutMs);
  });
}

// Enabled non-Pali translation lang ids in display order.
export function getEnabledTtsLangIds(settings) {
  if (!settings?.translations) return [];
  const order = Array.isArray(settings.translationOrder) ? settings.translationOrder : [];
  const ids = [];
  for (const id of order) {
    if (id === 'pali') continue;
    if (settings.translations[id] && TTS_LANG_ID_TO_CODE[id] && !ids.includes(id)) {
      ids.push(id);
    }
  }
  // Include enabled ids missing from the order list (same fallback as ReaderView).
  for (const [id, enabled] of Object.entries(settings.translations)) {
    if (id !== 'pali' && enabled && TTS_LANG_ID_TO_CODE[id] && !ids.includes(id)) {
      ids.push(id);
    }
  }
  return ids;
}

export function detectViewportStartTarget() {
  if (typeof document === 'undefined') return { para: null, pindex: null, line: null };
  const container =
    document.querySelector('main.content-area[data-active-pane="true"]') ||
    document.querySelector('main.content-area') ||
    document.querySelector('.content-area') ||
    document.querySelector('main');
  if (!container) return { para: null, pindex: null, line: null };
  const containerRect = container.getBoundingClientRect();
  const targetY = containerRect.top + 100;
  const paras = container.querySelectorAll('.reader-para-row[data-para]');
  let currentRow = null;
  for (const p of paras) {
    const r = p.getBoundingClientRect();
    if (r.top <= targetY && r.bottom > containerRect.top) {
      currentRow = p;
    }
  }
  if (!currentRow) {
    for (const p of paras) {
      const r = p.getBoundingClientRect();
      if (r.bottom >= containerRect.top) {
        currentRow = p;
        break;
      }
    }
  }
  if (!currentRow) return { para: null, pindex: null, line: null };
  const para = currentRow.getAttribute('data-para');
  const pindex = currentRow.getAttribute('data-pindex');
  let line = null;
  const sentPairs = currentRow.querySelectorAll?.('.sent-pair[data-line]') || [];
  if (sentPairs.length > 0) {
    for (const sp of sentPairs) {
      const sr = sp.getBoundingClientRect();
      if (sr.bottom > containerRect.top + 40) {
        line = sp.getAttribute('data-line');
        break;
      }
    }
    if (!line) {
      line = sentPairs[0].getAttribute('data-line');
    }
  }
  return { para, pindex, line };
}

// Viewport-top paragraph (same threshold as the MAT button in Footer.jsx).
export function detectViewportTopPara() {
  return detectViewportStartTarget().para;
}

function cleanSpokenText(raw) {
  if (!raw) return '';
  return raw
    .replace(/\s+/g, ' ')
    .replace(/^\s*\d+\s*[.।၊။]\s*/, '')
    .trim();
}

// Split long paragraphs into ~200-char sentence chunks (iOS Safari safety).
export function chunkTextForTts(text, maxLen = 200) {
  const clean = cleanSpokenText(text);
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];
  const sentences = clean.match(/[^.!?…。។၊।\n]+[.!?…。។၊।\n]+|[^.!?…。။၊।\n]+$/g) || [clean];
  const chunks = [];
  let current = '';
  for (const s of sentences) {
    const part = s.trim();
    if (!part) continue;
    if ((current + ' ' + part).trim().length <= maxLen) {
      current = (current + ' ' + part).trim();
    } else {
      if (current) chunks.push(current);
      if (part.length <= maxLen) {
        current = part;
      } else {
        // Hard-split very long runs without sentence boundaries.
        for (let i = 0; i < part.length; i += maxLen) {
          chunks.push(part.slice(i, i + maxLen).trim());
        }
        current = '';
      }
    }
  }
  if (current) chunks.push(current);
  return chunks.filter(Boolean);
}

export function extractSpokenTextFromBlock(block) {
  if (!block) return '';
  const content = block.querySelector?.('.reader-trans-content') || block;
  if (typeof content.cloneNode === 'function') {
    const clone = content.cloneNode(true);
    if (typeof clone.querySelectorAll === 'function') {
      const stripNodes = clone.querySelectorAll(
        '.reader-inissaya-pali, .reader-inissaya-bar, .paranum, .sent-paranum, .linked-def-row, .pb, button, svg'
      );
      for (const node of stripNodes) {
        if (typeof node.remove === 'function') {
          node.remove();
        } else if (node.parentNode && typeof node.parentNode.removeChild === 'function') {
          node.parentNode.removeChild(node);
        }
      }
    }
    return cleanSpokenText(clone.textContent || '');
  }
  return cleanSpokenText(content.textContent || '');
}

// Build speak items from the live DOM in document order, starting at startPara (and optional startLine).
// In sentence mode, interleaves languages sentence-by-sentence (S1 Lang A -> S1 Lang B -> S2 Lang A -> S2 Lang B).
export function buildTtsQueueFromDom(selectedLangIds, startPara = null, startLine = null) {
  if (typeof document === 'undefined' || !Array.isArray(selectedLangIds) || selectedLangIds.length === 0) {
    return [];
  }
  const container =
    document.querySelector('main.content-area[data-active-pane="true"]') ||
    document.querySelector('main.content-area') ||
    document.querySelector('.content-area') ||
    document.querySelector('main');
  if (!container) return [];
  const rows = Array.from(container.querySelectorAll('.reader-para-row[data-para]'));
  if (rows.length === 0) return [];

  let startIdx = 0;
  if (startPara) {
    const clean = String(startPara).replace(/^(?:para-?|p)/i, '').trim();
    const found = rows.findIndex((r) => (r.getAttribute('data-para') || '').trim() === clean);
    if (found >= 0) startIdx = found;
  }

  const items = [];
  for (let i = startIdx; i < rows.length; i++) {
    const row = rows[i];
    const para = (row.getAttribute('data-para') || '').trim();
    const pindex = row.getAttribute('data-pindex') || '';
    if (!para) continue;

    const sentPairs = Array.from(row.querySelectorAll?.('.sent-pair[data-line]') || []);
    if (sentPairs.length > 0) {
      let pairStartIdx = 0;
      if (i === startIdx && startLine !== null && startLine !== undefined && String(startLine).trim() !== '') {
        const cleanLine = String(startLine).trim();
        const foundPair = sentPairs.findIndex((sp) => (sp.getAttribute('data-line') || '').trim() === cleanLine);
        if (foundPair >= 0) pairStartIdx = foundPair;
      }

      let isFirstItemInPara = true;
      for (let pi = pairStartIdx; pi < sentPairs.length; pi++) {
        const pair = sentPairs[pi];
        const pairLine = (pair.getAttribute('data-line') || '').trim() || null;
        const blocks = Array.from(pair.querySelectorAll('.reader-trans-block[data-trans-lang]') || []);
        const byCode = new Map();
        for (const b of blocks) {
          const code = (b.getAttribute('data-trans-lang') || '').trim().toLowerCase();
          if (code && !byCode.has(code)) byCode.set(code, b);
        }
        for (const langId of selectedLangIds) {
          const code = TTS_LANG_ID_TO_CODE[langId];
          if (!code) continue;
          const block = byCode.get(code);
          if (!block) continue;
          const raw = extractSpokenTextFromBlock(block);
          if (!raw) continue;
          const line = (block.getAttribute('data-line') || '').trim() || pairLine;
          const chunks = chunkTextForTts(raw);
          chunks.forEach((text, ci) => {
            items.push({
              para,
              pindex,
              line,
              langId,
              langCode: code,
              text,
              chunkIndex: ci,
              chunkTotal: chunks.length,
              paraStart: isFirstItemInPara && ci === 0,
            });
          });
          isFirstItemInPara = false;
        }
      }
      continue;
    }

    // Paragraph / stack / side mode: group all blocks by language code (never drop extra blocks).
    const blocks = Array.from(row.querySelectorAll('.reader-trans-block[data-trans-lang]'));
    const byCode = new Map();
    for (const b of blocks) {
      const code = (b.getAttribute('data-trans-lang') || '').trim().toLowerCase();
      if (!code) continue;
      if (!byCode.has(code)) byCode.set(code, []);
      byCode.get(code).push(b);
    }
    let isFirstItemInPara = true;
    for (const langId of selectedLangIds) {
      const code = TTS_LANG_ID_TO_CODE[langId];
      if (!code) continue;
      const langBlocks = byCode.get(code);
      if (!langBlocks || langBlocks.length === 0) continue;
      for (const block of langBlocks) {
        const raw = extractSpokenTextFromBlock(block);
        if (!raw) continue;
        const line = (block.getAttribute('data-line') || '').trim() || null;
        const chunks = chunkTextForTts(raw);
        chunks.forEach((text, ci) => {
          items.push({
            para,
            pindex,
            line,
            langId,
            langCode: code,
            text,
            chunkIndex: ci,
            chunkTotal: chunks.length,
            paraStart: isFirstItemInPara && ci === 0,
          });
        });
        isFirstItemInPara = false;
      }
    }
  }
  return items;
}

export function findTtsHighlightBlock(item, root = null) {
  if (!item) return null;
  const doc = root || (typeof document !== 'undefined' ? document : null);
  if (!doc) return null;
  const container =
    doc.querySelector?.('main.content-area[data-active-pane="true"]') ||
    doc.querySelector?.('main.content-area') ||
    doc.querySelector?.('.content-area') ||
    doc.querySelector?.('main') ||
    doc;
  const cssEscape =
    typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape
      : (v) => String(v).replace(/["\\]/g, '\\$&');

  let row = null;
  if (item.pindex !== '' && item.pindex !== null && item.pindex !== undefined) {
    row = container.querySelector?.(`.reader-para-row[data-pindex="${cssEscape(String(item.pindex))}"]`) || null;
  }
  if (!row && item.para) {
    row = container.querySelector?.(`.reader-para-row[data-para="${cssEscape(String(item.para))}"]`) || null;
  }
  if (!row) return null;
  const langCode = cssEscape(String(item.langCode || ''));
  if (item.line !== null && item.line !== undefined && String(item.line) !== '') {
    const exact = row.querySelector?.(
      `.reader-trans-block[data-trans-lang="${langCode}"][data-line="${cssEscape(String(item.line))}"]`
    );
    if (exact) return exact;
  }
  return row.querySelector?.(`.reader-trans-block[data-trans-lang="${langCode}"]`) || null;
}

export function getTtsVoices() {
  if (!isTtsSupported()) return [];
  try {
    return window.speechSynthesis.getVoices() || [];
  } catch {
    return [];
  }
}

// Voice scoring: Google voices first (male preferred), then premium/Siri/
// neural quality, exact-locale match, enhanced, remote. Eloquence/novelty/
// whisper/bubbles fallbacks are filtered out when alternatives exist.
function scoreTtsVoice(v, bcp47, prefix) {
  let s = 0;
  const id = `${v.voiceURI || ''} ${v.name || ''}`.toLowerCase();
  const isMale = /male/.test(id) && !/female/.test(id);
  if (id.includes('google')) s += 5;
  if (isMale) s += 4;
  if (/premium|siri|neural|natural/.test(id)) s += 3;
  else if (v.quality === 'premium') s += 3;
  if (v.quality === 'enhanced' || /enhanced/.test(id)) s += 2;
  if (v.localService === false) s += 1;
  if ((v.lang || '').toLowerCase() === bcp47) s += 2;
  else if (prefix && (v.lang || '').toLowerCase().startsWith(prefix + '-')) s += 1;
  return s;
}

function isJunkTtsVoice(v) {
  const id = `${v.voiceURI || ''} ${v.name || ''}`.toLowerCase();
  return id.includes('eloquence') || id.includes('novelty') || id.includes('whisper') || id.includes('bubbles');
}

// Best voice for a TTS language: lang-prefix match, Google male first.
export function pickVoiceForLang(voices, langId) {
  if (!Array.isArray(voices) || voices.length === 0) return null;
  const bcp47 = (TTS_LANG_ID_TO_BCP47[langId] || '').toLowerCase();
  const prefix = bcp47.split('-')[0] || '';
  const matching = voices.filter((v) => {
    const vl = (v.lang || '').toLowerCase();
    return vl === bcp47 || (prefix && (vl === prefix || vl.startsWith(prefix + '-')));
  });
  const pool = matching.length > 0 ? matching : voices;
  const usable = pool.filter((v) => !isJunkTtsVoice(v));
  const list = usable.length > 0 ? usable : pool;
  return list.slice().sort((a, b) => scoreTtsVoice(b, bcp47, prefix) - scoreTtsVoice(a, bcp47, prefix))[0] || null;
}

export function voicesForLang(voices, langId) {
  if (!Array.isArray(voices)) return [];
  const bcp47 = (TTS_LANG_ID_TO_BCP47[langId] || '').toLowerCase();
  const prefix = bcp47.split('-')[0] || '';
  return voices
    .filter((v) => {
      const vl = (v.lang || '').toLowerCase();
      return vl === bcp47 || (prefix && (vl === prefix || vl.startsWith(prefix + '-')));
    })
    .slice()
    .sort((a, b) => scoreTtsVoice(b, bcp47, prefix) - scoreTtsVoice(a, bcp47, prefix));
}
