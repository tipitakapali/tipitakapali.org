'use client';

import React, { useState, useRef, useEffect, useCallback, useMemo, useId } from 'react';
import {
  BookSearch,
  X,
  Search,
  ArrowLeft,
  History,
  Clock,
  Trash2,
  Layers,
  PanelLeft,
  PanelRight,
  Maximize2,
  Minimize2,
  ZoomIn,
  ZoomOut,
  Sparkles,
  ExternalLink,
  Split,
  BookOpen,
  Languages,
  RotateCcw,
  ChevronDown,
  ChevronUp,
  Pin,
  PinOff,
} from 'lucide-react';
import { useDictionary, DEFAULT_DICT_ORDER, DEFAULT_DICT_ENABLED } from '../context/DictionaryContext';
import { useThemeSettings } from '../context/ThemeSettingsContext';
import { useTabs } from '../context/TabContext';
import BoldDefinitionSection from './BoldDefinitionSection';
import { typeVelthuis, convertAnyToRoman, convertPaliScript, cleanDictionaryQuery } from '../services/transliterate';
import { fetchDictionaryInflection, fetchDictionarySuggestions } from '../services/api';
import { restoreMinifiedLinks } from '../services/dpdFeedback';

// Helper to highlight exact matching inflections in table cells (CC BY-NC-SA 4.0 DPD)
function highlightInflections(searchTerm, container, targetScript = 'roman') {
  if (!searchTerm || !container) return;
  const romanSearch = searchTerm.toLowerCase().trim();
  const convertedSearch =
    targetScript && targetScript !== 'roman'
      ? convertPaliScript(searchTerm, targetScript)?.toLowerCase().trim()
      : null;

  const inflectionTables = container.querySelectorAll('table.inflection');

  inflectionTables.forEach((table) => {
    const cells = table.querySelectorAll('td');
    cells.forEach((cell) => {
      const cellHTML = cell.innerHTML;
      const parts = cellHTML.split(/<br\s*\/?>/i);
      let modified = false;

      const newParts = parts.map((part) => {
        const tempElement = document.createElement('div');
        tempElement.innerHTML = part;
        const partText = (tempElement.textContent || '').toLowerCase().trim();

        if (partText === romanSearch || (convertedSearch && partText === convertedSearch)) {
          modified = true;
          return `<span class="inflection-highlight font-bold text-[var(--accent)] bg-[var(--accent-light)] px-1 py-0.5 rounded shadow-xs">${part}</span>`;
        }
        return part;
      });

      if (modified) {
        cell.innerHTML = newParts.join('<br>');
      }
    });
  });
}

const DICT_WORD_CHAR_RE = /[\p{L}\p{M}]/u;

const DICT_LOCALE_MAP = {
  pali: 'pi',
  pi: 'pi',
  english: 'en',
  en: 'en',
  vietnamese: 'vi',
  vi: 'vi',
  myanmar: 'my',
  my: 'my',
  my_nissaya: 'my',
  sinhala: 'si',
  si: 'si',
  chinese: 'zh',
  zh: 'zh',
  khmer: 'km',
  km: 'km',
  thai: 'th',
  th: 'th',
  lao: 'lo',
  lo: 'lo',
  tamil: 'ta',
  ta: 'ta',
  hindi: 'hi',
  hi: 'hi',
  german: 'de',
  de: 'de',
  japanese: 'ja',
  ja: 'ja',
  korean: 'ko',
  ko: 'ko',
  indonesian: 'id',
  id: 'id',
  nepali: 'ne',
  ne: 'ne',
  bengali: 'bn',
  be: 'bn',
  spanish: 'es',
  es: 'es',
  french: 'fr',
  fr: 'fr',
  portuguese: 'pt',
  pt: 'pt',
  russian: 'ru',
  ru: 'ru',
  czech: 'cs',
  cs: 'cs',
  marathi: 'mr',
  mr: 'mr',
  malay: 'ms',
  ms: 'ms',
  kannada: 'kn',
  kn: 'kn',
  gujarati: 'gu',
  gu: 'gu',
  telugu: 'te',
  te: 'te',
};

const dictSegmenterCache = new Map();

function getDictSegmenter(locale) {
  if (typeof Intl === 'undefined' || !Intl.Segmenter) return null;
  if (dictSegmenterCache.has(locale)) return dictSegmenterCache.get(locale);
  try {
    const seg = new Intl.Segmenter(locale, { granularity: 'word' });
    dictSegmenterCache.set(locale, seg);
    return seg;
  } catch (_) {
    dictSegmenterCache.set(locale, null);
    return null;
  }
}

export function extractWordBoundsAtTextOffset(text, offset, lang = null) {
  if (!text || typeof text !== 'string') return null;
  const safeOffset = Math.max(0, Math.min(offset || 0, text.length));
  const normLang = lang ? String(lang).trim().toLowerCase() : null;

  // Non-Pāḷi / non-Nissaya translation text uses Intl.Segmenter so Thai, CJK, Khmer, Lao, Myanmar, etc. segment cleanly
  if (normLang && normLang !== 'pali' && normLang !== 'pi' && normLang !== 'my_nissaya') {
    const locale = DICT_LOCALE_MAP[normLang] || 'en';
    const segmenter = getDictSegmenter(locale);
    if (segmenter) {
      const probe = Math.min(safeOffset, Math.max(0, text.length - 1));
      const segments = Array.from(segmenter.segment(text));
      for (const seg of segments) {
        const s = seg.index;
        const e = s + seg.segment.length;
        if (seg.isWordLike && probe >= s && probe < e) {
          return { word: seg.segment.trim(), start: s, end: e };
        }
      }
      for (const seg of segments) {
        const s = seg.index;
        const e = s + seg.segment.length;
        if (seg.isWordLike && (safeOffset === e || probe === e)) {
          return { word: seg.segment.trim(), start: s, end: e };
        }
      }
    }
  }

  let start = safeOffset;
  let end = start;

  // If cursor landed immediately after a word char (e.g. on boundary or space right after word),
  // step back 1 when current char is not a word char and previous char is.
  if (
    start > 0 &&
    (start >= text.length || !DICT_WORD_CHAR_RE.test(text[start])) &&
    DICT_WORD_CHAR_RE.test(text[start - 1])
  ) {
    start--;
    end = start;
  }

  while (start > 0 && DICT_WORD_CHAR_RE.test(text[start - 1])) {
    start--;
  }
  while (end < text.length && DICT_WORD_CHAR_RE.test(text[end])) {
    end++;
  }

  const word = text.slice(start, end).trim();
  return word ? { word, start, end } : null;
}

export function extractWordAtTextOffset(text, offset, lang = null) {
  return extractWordBoundsAtTextOffset(text, offset, lang)?.word || '';
}

export function isPointInsideDictRangeRects(range, clientX, clientY, tolerance = 6) {
  if (!range || typeof range.getClientRects !== 'function') return true;
  if (typeof clientX !== 'number' || typeof clientY !== 'number') return true;
  const rects = range.getClientRects();
  if (!rects || rects.length === 0) return true;
  const nonZeroRects = Array.from(rects).filter((r) => r.width > 0 || r.height > 0);
  if (nonZeroRects.length === 0) return true;
  return nonZeroRects.some(
    (r) =>
      clientX >= r.left - tolerance &&
      clientX <= r.right + tolerance &&
      clientY >= r.top - tolerance &&
      clientY <= r.bottom + tolerance
  );
}

function findOffsetInTextNodeAtPoint(textNode, clientX, clientY, tolerance = 6) {
  const len = (textNode?.textContent || '').length;
  if (len === 0 || typeof document === 'undefined' || typeof document.createRange !== 'function') {
    return 0;
  }
  const probe = document.createRange();
  let bestOffset = 0;
  let bestDist = Infinity;
  for (let i = 0; i < len; i++) {
    probe.setStart(textNode, i);
    probe.setEnd(textNode, i + 1);
    const rects = probe.getClientRects?.();
    if (!rects || rects.length === 0) continue;
    for (let rIdx = 0; rIdx < rects.length; rIdx++) {
      const r = rects[rIdx];
      if (r.width === 0 && r.height === 0) continue;
      if (
        clientX >= r.left - tolerance &&
        clientX <= r.right + tolerance &&
        clientY >= r.top - tolerance &&
        clientY <= r.bottom + tolerance
      ) {
        if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) {
          return i;
        }
        const cx = (r.left + r.right) / 2;
        const cy = (r.top + r.bottom) / 2;
        const dist = Math.hypot(clientX - cx, clientY - cy);
        if (dist < bestDist) {
          bestDist = dist;
          bestOffset = i;
        }
      }
    }
  }
  return bestOffset;
}

function resolveDictTextNodeAndOffset(container, rawOffset, clientX, clientY) {
  if (!container) return null;
  if (container.nodeType === 3 /* Node.TEXT_NODE */) {
    return { node: container, offset: rawOffset || 0 };
  }
  if (container.nodeType !== 1 /* Node.ELEMENT_NODE */ || typeof document === 'undefined') {
    return null;
  }

  const children = container.childNodes || [];
  const directCandidates = [];
  if (children[rawOffset]) directCandidates.push(children[rawOffset]);
  if (rawOffset > 0 && children[rawOffset - 1]) directCandidates.push(children[rawOffset - 1]);

  const seen = new Set();
  const orderedTextNodes = [];
  const collectText = (root) => {
    if (!root) return;
    if (root.nodeType === 3) {
      if (!seen.has(root) && (root.textContent || '').trim()) {
        seen.add(root);
        orderedTextNodes.push(root);
      }
      return;
    }
    if (typeof document.createTreeWalker === 'function') {
      const walker = document.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */, null, false);
      let n;
      while ((n = walker.nextNode())) {
        if (!seen.has(n) && (n.textContent || '').trim()) {
          seen.add(n);
          orderedTextNodes.push(n);
        }
      }
    }
  };

  for (const cand of directCandidates) collectText(cand);
  collectText(container);

  if (orderedTextNodes.length === 0) return null;

  if (typeof document.createRange === 'function' && typeof clientX === 'number' && typeof clientY === 'number') {
    for (const tol of [0, 6]) {
      let fallbackHit = null;
      for (const tn of orderedTextNodes) {
        const r = document.createRange();
        r.selectNodeContents(tn);
        if (isPointInsideDictRangeRects(r, clientX, clientY, tol)) {
          const offset = findOffsetInTextNodeAtPoint(tn, clientX, clientY, tol);
          if (extractWordAtTextOffset(tn.textContent || '', offset)) {
            return { node: tn, offset };
          }
          if (!fallbackHit) {
            fallbackHit = { node: tn, offset };
          }
        }
      }
      if (fallbackHit && tol === 6) {
        return fallbackHit;
      }
    }
  }

  return { node: orderedTextNodes[0], offset: 0 };
}

// Helper to extract word under cursor on click event (supports all 17 Pāḷi scripts, combining marks, and English)
export function extractWordFromPointerEvent(e) {
  if (typeof document === 'undefined' || !e) return '';
  let range = null;
  if (document.caretRangeFromPoint) {
    range = document.caretRangeFromPoint(e.clientX, e.clientY);
  } else if (document.caretPositionFromPoint) {
    const pos = document.caretPositionFromPoint(e.clientX, e.clientY);
    if (pos && pos.offsetNode) {
      range = document.createRange();
      range.setStart(pos.offsetNode, pos.offset);
      range.collapse(true);
    }
  }

  if (!range || !range.startContainer) return '';
  const resolved = resolveDictTextNodeAndOffset(range.startContainer, range.startOffset, e.clientX, e.clientY);
  if (!resolved || !resolved.node) return '';

  const text = resolved.node.textContent || '';
  const offset = resolved.offset || 0;
  const transEl =
    resolved.node.parentElement?.closest?.('[data-trans-lang]') ||
    e.target?.closest?.('[data-trans-lang]') ||
    null;
  const transLang = transEl?.getAttribute?.('data-trans-lang') || null;
  const extracted = extractWordBoundsAtTextOffset(text, offset, transLang);
  if (!extracted?.word) return '';
  const { word: raw, start, end } = extracted;

  if (typeof document.createRange === 'function') {
    const wordRange = document.createRange();
    wordRange.setStart(resolved.node, start);
    wordRange.setEnd(resolved.node, end);
    if (!isPointInsideDictRangeRects(wordRange, e.clientX, e.clientY, 6)) {
      return '';
    }
  }

  return raw;
}

// Helper to selectively convert only Pāḷi content in dictionary entries (leaves English buttons, definitions, & EPD English headwords untouched)
function convertDictionaryEntryHtml(rawHtml, dictType, targetScript) {
  if (!rawHtml) return '';
  let restored = dictType === 'dpd' ? restoreMinifiedLinks(rawHtml) : rawHtml;

  // DPD: Hide button-box by default and inject toggle play button at end of definition
  if (dictType === 'dpd' && !restored.includes('dpd-toggle-play-btn')) {
    const toggleBtnHtml =
      '<button type="button" class="dpd-toggle-play-btn" title="Toggle buttons" aria-label="Toggle buttons" aria-expanded="false"><svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"></path></svg></button>';
    if (/<\/div>\s*<div\s+class=["']?(?:button[-_]box)/i.test(restored)) {
      restored = restored.replace(
        /(<\/div>\s*<div\s+class=["']?(button[-_]box)([^"'>]*)["']?>)/gi,
        ` ${toggleBtnHtml}</div><div class="$2 dpd-collapsed$3">`
      );
    } else {
      restored = restored.replace(
        /<div\s+class=["']?(button[-_]box)([^"'>]*)["']?>/gi,
        `${toggleBtnHtml}<div class="$1 dpd-collapsed$2">`
      );
    }
  }

  // DPD: Change audio play icon to a speaker icon (Task 2)
  if (dictType === 'dpd') {
    const speakerSvg =
      '<svg viewBox="0 0 24 24" fill="currentColor" height="16px" width="16px"><path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z"></path></svg>';
    restored = restored.replace(
      /(<a\b[^>]*\bclass=["'][^"']*\bplay\b[^"']*["'][^>]*>)\s*<svg[^>]*>[\s\S]*?<\/svg>/gi,
      `$1${speakerSvg}`
    );
  }

  if (!targetScript || targetScript === 'roman') return restored;
  if (typeof window === 'undefined') return restored;

  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(restored, 'text/html');

    if (dictType === 'dpd') {
      // 1. Process sections / entries in DPD
      const sections = doc.querySelectorAll('section.dp9, .dp9');
      if (sections.length > 0) {
        sections.forEach((sec) => {
          // Check if this section is an EPD (English-Pāḷi Dictionary) entry
          const isEpd = sec.querySelector('b.epd, .epd') !== null;
          if (isEpd) {
            // EPD entry:
            // The headword (span.p1w, span.p2w) is the English lookup word (e.g. "cheerful", "happy").
            // DO NOT convert the English headword!
            // Convert only the Pāḷi target words in b.epd / .epd:
            sec.querySelectorAll('b.epd, .epd').forEach((el) => {
              const text = el.textContent || '';
              const converted = convertPaliScript(text, targetScript);
              if (converted) el.textContent = converted;
            });
          } else {
            // Regular DPD entry: headwords (span.p1w, span.p2w, span.p3w, span.pp1w, span.pp2w, span.pm1w, span.pm2w) are Pāḷi
            sec.querySelectorAll('span.p1w, span.p2w, span.p3w, span.pp1w, span.pp2w, span.pm1w, span.pm2w').forEach((el) => {
              const text = el.textContent || '';
              const converted = convertPaliScript(text, targetScript);
              if (converted) el.textContent = converted;
            });
          }
        });
      } else {
        // Fallback for flat HTML
        const isEpd = doc.querySelector('b.epd, .epd') !== null;
        if (isEpd) {
          doc.querySelectorAll('b.epd, .epd').forEach((el) => {
            const text = el.textContent || '';
            const converted = convertPaliScript(text, targetScript);
            if (converted) el.textContent = converted;
          });
        } else {
          doc.querySelectorAll('span.p1w, span.p2w, span.p3w, span.pp1w, span.pp2w, span.pm1w, span.pm2w').forEach((el) => {
            const text = el.textContent || '';
            const converted = convertPaliScript(text, targetScript);
            if (converted) el.textContent = converted;
          });
        }
      }

      // 2. Convert root and compound family headwords in table headers (these are Pāḷi)
      doc.querySelectorAll('table.family th, table.root_family th').forEach((el) => {
        const text = el.textContent || '';
        if (!/^(Total|Count|ID|No\.)/i.test(text)) {
          const converted = convertPaliScript(text, targetScript);
          if (converted) el.textContent = converted;
        }
      });

      // 3. Convert deconstructor lines and terms (these are Pāḷi)
      doc.querySelectorAll('.dp9 p.dec, .dp9 .dec-term, .dec').forEach((el) => {
        const text = el.textContent || '';
        const converted = convertPaliScript(text, targetScript);
        if (converted) el.textContent = converted;
      });
    } else if (dictType === 'pts') {
      doc.querySelectorAll('span.pp1w, span.pp2w').forEach((el) => {
        const text = el.textContent || '';
        const converted = convertPaliScript(text, targetScript);
        if (converted) el.textContent = converted;
      });
    } else if (dictType === 'abd') {
      doc.querySelectorAll('span.pm1w, span.pm2w').forEach((el) => {
        const text = el.textContent || '';
        const converted = convertPaliScript(text, targetScript);
        if (converted) el.textContent = converted;
      });
    } else if (dictType === 'psd') {
      doc.querySelectorAll('span.psdW, span.p2w').forEach((el) => {
        const text = el.textContent || '';
        const converted = convertPaliScript(text, targetScript);
        if (converted) el.textContent = converted;
      });
    } else if (dictType === 'splitter') {
      doc.querySelectorAll('span.p2w, p.dec, .dec-term').forEach((el) => {
        const text = el.textContent || '';
        const converted = convertPaliScript(text, targetScript);
        if (converted) el.textContent = converted;
      });
    }

    return doc.body.innerHTML;
  } catch (err) {
    console.warn('Error converting dictionary entry script:', err);
    return rawHtml;
  }
}

// Helper to extract concise summary information from a DPD HTML entry (matches dpdict.net & @tpo export)
function extractDpdSummaryItem(rawHtml, fallbackWord = '') {
  if (!rawHtml) {
    return { headword: fallbackWord, pos: '', enMeaning: '', viMeaning: '', viLit: '', construction: '', isEpd: false };
  }

  // 1. Headword (quoted or unquoted class)
  const hwMatch = rawHtml.match(/<span class=["']?(?:p1w|p2w|p3w|pm1w|pm2w|pp1w|pp2w)["']?[^>]*>([\s\S]*?)<\/span>/i);
  let headword = hwMatch ? hwMatch[1].replace(/<[^>]+>/g, '').trim() : fallbackWord;

  // 1.5 Check if this is an English-Pali Dictionary (EPD) entry
  const isEpd = /<b class=["']?epd["']?>|class=["']?epd["']?/i.test(rawHtml);
  if (isEpd) {
    let epdMeaning = '';
    const epdContentMatch = rawHtml.match(/<div class=["']?dpd(?:\s+[^"'>]*)?["']?>\s*<p[^>]*>([\s\S]*?)<\/div>/i);
    if (epdContentMatch) {
      let clean = epdContentMatch[1].replace(/<br\s*\/?>/gi, '; ');
      clean = clean.replace(/<b class=["']?epd["']?>[\s\S]*?<\/b>/gi, '');
      clean = clean.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      epdMeaning = clean.slice(0, 110);
    }
    return {
      headword,
      pos: 'English.',
      viMeaning: '',
      viLit: '',
      enMeaning: epdMeaning,
      construction: '',
      isEpd: true,
    };
  }

  // 1.6 Check if this is a Root entry (<p>root. <b>√brah</b>...)
  const rootMatch = rawHtml.match(/<p>root\.\s*<b>([^<]+)<\/b>(?:<sup>[^<]*<\/sup>)?\s*([^(<]*)\(([^)]+)\)/i);
  if (rootMatch) {
    const rootSign = rootMatch[1].trim();
    const group = rootMatch[2].trim();
    const meaning = rootMatch[3].trim();
    return {
      headword: rootSign || headword,
      pos: 'root.',
      viMeaning: '',
      viLit: '',
      enMeaning: meaning ? `${meaning}` : '',
      construction: group,
      isEpd: false,
    };
  }
  const rootFallback = rawHtml.match(/<p>root\.\s*<b>([^<]+)<\/b>(?:<sup>[^<]*<\/sup>)?\s*([^<]+)/i);
  if (rootFallback) {
    return {
      headword: rootFallback[1].trim() || headword,
      pos: 'root.',
      viMeaning: '',
      viLit: '',
      enMeaning: rootFallback[2].trim().slice(0, 80),
      construction: '',
      isEpd: false,
    };
  }

  // 2. Vietnamese meaning (from customized @tpo export)
  let viPos = '';
  let viMeaning = '';
  let viLit = '';
  const viMatch = rawHtml.match(/<p class=["']?dpd-meaning-vi["']?>([\s\S]*?)<\/p>/i);
  if (viMatch) {
    const viContent = viMatch[1];
    const viPosMatch = viContent.match(/^\s*([^<]+?\.)/);
    if (viPosMatch) viPos = viPosMatch[1].trim();
    const viBoldMatch = viContent.match(/<b>([\s\S]*?)<\/b>/i);
    if (viBoldMatch) viMeaning = viBoldMatch[1].replace(/<[^>]+>/g, '').trim();
    const viLitMatch = viContent.match(/<span class=["']?meaning-lit["']?>([\s\S]*?)<\/span>/i);
    if (viLitMatch) viLit = viLitMatch[1].replace(/<[^>]+>/g, '').trim();
  }

  // 3. English meaning
  let enPos = '';
  let enMeaning = '';
  let construction = '';
  const enMatch =
    rawHtml.match(/<p class=["']?dpd-meaning-en["']?>([\s\S]*?)<\/p>/i) ||
    rawHtml.match(/<div class=["']?dpd(?:\s+[^"'>]*)?["']?>\s*<p[^>]*>([\s\S]*?)<\/p>/i);

  if (enMatch) {
    const enContent = enMatch[1];
    const enPosMatch = enContent.match(/^\s*([a-z\s]+?\.)/i);
    if (enPosMatch) enPos = enPosMatch[1].trim();

    const constrMatch = enContent.match(/\[([^\]]+)\]/);
    if (constrMatch) construction = constrMatch[1].trim();

    const enBoldMatch = enContent.match(/<b>([\s\S]*?)<\/b>/i);
    if (enBoldMatch) {
      enMeaning = enBoldMatch[1].replace(/<[^>]+>/g, '').trim();
    } else {
      let clean = enContent.replace(/\[[^\]]+\]/g, '');
      clean = clean.replace(/<span class=["']?gray["']?>[\s\S]*?<\/span>/gi, '');
      clean = clean.replace(/<[^>]+>/g, ' ');
      if (enPos && clean.trim().toLowerCase().startsWith(enPos.toLowerCase())) {
        clean = clean.trim().slice(enPos.length).trim();
      }
      enMeaning = clean.replace(/\s+/g, ' ').trim().slice(0, 110);
    }
  }

  return {
    headword,
    pos: viPos || enPos,
    viMeaning,
    viLit,
    enMeaning,
    construction,
    isEpd: false,
  };
}

// Helper to extract concise preview information for other dictionaries (PTS, ABD, PSD, SANS, Splitter)
function extractOtherSummaryItem(rawHtml, dictType, fallbackWord = '', index = 0) {
  if (!rawHtml) {
    return { headword: fallbackWord || `Meaning ${index + 1}`, label: `Meaning ${index + 1}`, pos: '', snippet: '' };
  }

  if (dictType === 'pts') {
    const hwM = rawHtml.match(/<b>([A-Za-zāīūṭḍṅñṇḷṃ\s]+)(?:<sup>(\d+)<\/sup>)?<\/b>/i);
    const hw = hwM ? hwM[1].trim() + (hwM[2] ? ` ${hwM[2]}` : '') : (fallbackWord || `Meaning ${index + 1}`);
    const posM = rawHtml.match(/<b>(?:[A-Za-zāīūṭḍṅñṇḷṃ\s]|<sup>\d+<\/sup>)+<\/b>\s*(\([^)]+\))/i);
    const pos = posM ? posM[1].trim() : '';
    let clean = rawHtml.replace(/<span class=["']?pp[12]w["']?>[\s\S]*?<\/span><br\s*\/?>/gi, '');
    clean = clean.replace(/<div class=["']?pts15["']?>/gi, '');
    const bracketM = clean.match(/<b>[\s\S]*?<\/b>\s*(?:\([^)]+\))?\s*\[[\s\S]*?\]/i);
    let after = bracketM ? clean.slice(bracketM.index + bracketM[0].length) : clean.replace(/<b>[\s\S]*?<\/b>/i, '');
    after = after.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (after.startsWith('.')) after = after.slice(1).trim();
    return { headword: hw, label: hw, pos, snippet: after.slice(0, 100) };
  }

  if (dictType === 'abd') {
    const wordM = rawHtml.match(/<p class=["']?word["']?>\s*([^<\s]+)\s*(?:<span class=["']?gender["']?>\s*([^<]+)<\/span>)?/i);
    const hw = wordM ? wordM[1].trim() : (fallbackWord || `Meaning ${index + 1}`);
    const gender = wordM && wordM[2] ? wordM[2].trim() : '';
    const defM = rawHtml.match(/<div class=["']?definition["']?>([\s\S]*?)<\/div>/i);
    let snippet = '';
    if (defM) {
      snippet = defM[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    } else {
      const vigM = rawHtml.match(/<div class=["']?viggaha["']?>([\s\S]*?)<\/div>/i);
      snippet = vigM ? vigM[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : '';
    }
    return { headword: hw, label: gender ? `${hw} ${gender}` : hw, pos: gender, snippet: snippet.slice(0, 100) };
  }

  if (dictType === 'psd') {
    const dictNameM = rawHtml.match(/<div class=["']?psdT["']?>([^<]+)<\/div>/i);
    const hwM = rawHtml.match(/<span class=["']?(?:p2w|psdW|p1w)["']?[^>]*>([^<]+)<\/span>/i);
    const hw = hwM ? hwM[1].trim() : (fallbackWord || `Meaning ${index + 1}`);
    const posM = rawHtml.match(/<r[^>]*>([^<]+)<\/r>/i);
    const pos = posM ? posM[1].trim() : '';
    const dictName = dictNameM ? dictNameM[1].trim() : '';
    const shortDict = dictName.includes('බුද්ධදත්ත')
      ? 'Buddhadatta'
      : dictName.includes('සුමඞ්ගල')
      ? 'Sumangala'
      : dictName.slice(0, 18);
    const liM = rawHtml.match(/<li>([\s\S]*?)<\/li>/i);
    let snippet = '';
    if (liM) {
      let liText = liM[1].replace(/<r[^>]*>[\s\S]*?<\/r>/gi, '');
      snippet = liText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    }
    return { headword: hw, label: shortDict ? `${hw} (${shortDict})` : hw, pos, snippet: snippet.slice(0, 100) };
  }

  if (dictType === 'sans') {
    const dictNameM = rawHtml.match(/<div class=["']?Dn["']?>([^<]+)<\/div>/i);
    const hwM = rawHtml.match(/<span class=["']?sdata["']?>([^<]+)<\/span>/i);
    const hw = hwM ? hwM[1].trim() : (fallbackWord || `Meaning ${index + 1}`);
    const dictName = dictNameM ? dictNameM[1].trim() : '';
    const shortDict = dictName.includes('Edgerton')
      ? 'Edgerton'
      : dictName.includes('Monier-Williams')
      ? 'Monier-Williams'
      : dictName.includes('Apte')
      ? 'Apte'
      : dictName.slice(0, 18);
    let after = rawHtml.replace(/^[\s\S]*?\[Printed book page [^\]]+\]\s*/i, '');
    after = after.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (hw && after.toLowerCase().startsWith(hw.toLowerCase())) {
      after = after.slice(hw.length).trim();
    }
    return { headword: hw, label: shortDict || `Meaning ${index + 1}`, pos: '', snippet: after.slice(0, 100) };
  }

  if (dictType === 'splitter') {
    const hwM = rawHtml.match(/<span class=["']?p2w["']?[^>]*>([^<]+)<\/span>/i);
    const hw = hwM ? hwM[1].trim() : (fallbackWord || `Split ${index + 1}`);
    const decs = [];
    const decRegex = /<p class=["']?dec["']?>([\s\S]*?)<\/p>/gi;
    let m;
    while ((m = decRegex.exec(rawHtml)) !== null) {
      const part = m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      if (part) decs.push(part);
    }
    const snippet = decs.join(' • ');
    return { headword: hw, label: hw, pos: '', snippet: snippet.slice(0, 100) };
  }

  const clean = rawHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return {
    headword: fallbackWord || `Meaning ${index + 1}`,
    label: `Meaning ${index + 1}`,
    pos: '',
    snippet: clean.slice(0, 90),
  };
}

export function shouldDismissUnpinnedDictionaryOnClick(
  e,
  {
    isOpen = false,
    isPinned = false,
    dockMode = 'side',
    panelEl = null,
    selectionText = '',
    lastResizeEndTime = 0,
    startedInsidePanel = false,
    now = Date.now(),
  } = {}
) {
  if (!isOpen || isPinned || dockMode === 'modal') return false;
  if (now - lastResizeEndTime < 250) return false;
  if (startedInsidePanel) return false;
  if (e?.__tpoWordClicked || e?.nativeEvent?.__tpoWordClicked) return false;
  if (e?.__tpoInsideDictPanel || e?.nativeEvent?.__tpoInsideDictPanel) return false;
  if (selectionText && selectionText.trim().length > 1) return false;

  const target = e?.target;
  if (!target) return false;
  if (panelEl && typeof panelEl.contains === 'function' && panelEl.contains(target)) {
    return false;
  }
  if (panelEl && typeof e?.composedPath === 'function') {
    const path = e.composedPath();
    if (Array.isArray(path) && path.includes(panelEl)) {
      return false;
    }
  }
  if (typeof target.closest === 'function') {
    if (target.closest('[data-dict-trigger], .dict-quick-btn')) {
      return false;
    }
    if (
      target.closest(
        'button, a[href], input, select, textarea, label, [role="button"], [role="tab"], [role="menuitem"], [role="dialog"], [aria-modal="true"], .book-tab, .tree-row, .linked-def-chip, .linked-def-more-btn, [data-goto-type], .modal-overlay, .modal-backdrop, .fixed.inset-0'
      )
    ) {
      return false;
    }
  }
  return true;
}

export function shouldCloseDictOnReaderOpen({
  dockMode = 'side',
  isPinned = false,
  viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1280,
} = {}) {
  if (dockMode === 'modal') return true;
  if (!isPinned) return true;
  if (Number.isFinite(viewportWidth) && viewportWidth < 768) return true;
  return false;
}

export function buildBoldPassageOpenOpts(item, fallbackWord = '') {
  if (!item) return { lang: 'pali' };
  const rawSentenceHtml = item.sentence_html || '';
  const boldTagMatch = rawSentenceHtml ? rawSentenceHtml.match(/<b\b[^>]*>([\s\S]*?)<\/b>/i) : null;
  const extractedBold = boldTagMatch
    ? boldTagMatch[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
    : '';
  const cleanSentenceSnippet = rawSentenceHtml
    ? rawSentenceHtml
        .replace(/<[^>]+>/g, '')
        .replace(/^\s*\d+\s*\.\s*/, '')
        .replace(/\s+/g, ' ')
        .trim()
    : '';
  return {
    targetChapterIdx: item.chapter_index,
    targetParaIndex: item.para_index,
    targetParaNum: item.para_num,
    targetLineId: item.line_id,
    targetWord: item.word || fallbackWord || undefined,
    targetBold: item.bold || extractedBold || undefined,
    targetSnippet: cleanSentenceSnippet || item.context || item.meaning || undefined,
    lang: 'pali',
  };
}

export default function DictionaryModal() {
  const {
    isOpen,
    queryWord,
    displayWord,
    activeDictTab,
    dockMode,
    isPinned = false,
    fontSizeMultiplier,
    history,
    historyIndex,
    lookupData,
    isLoading,
    isBackgroundLoading,
    error,
    openDictionary,
    closeDictionary,
    performLookup,
    goBack,
    setDictTab,
    setDockMode,
    togglePinned,
    setFontSizeMultiplier,
    setDisplayWord,
    clearDictionaryInput,
    dictOrder,
    dictEnabled,
    lookupHistory,
    clearLookupHistory,
    removeLookupHistoryItem,
  } = useDictionary();

  const { settings } = useThemeSettings();
  const [localInput, setLocalInput] = useState('');
  const inputRef = useRef(null);
  const contentContainerRef = useRef(null);
  const modalPanelRef = useRef(null);
  const contentPointerDownRef = useRef(null);
  const pointerDownInsidePanelRef = useRef(false);

  const markInsideDictPanel = useCallback((e) => {
    if (!e) return;
    e.__tpoInsideDictPanel = true;
    if (e.nativeEvent) e.nativeEvent.__tpoInsideDictPanel = true;
  }, []);

  const markPointerDownInsideDictPanel = useCallback((e) => {
    pointerDownInsidePanelRef.current = true;
    markInsideDictPanel(e);
  }, [markInsideDictPanel]);

  // History Dropdown State & Refs
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const historyBtnRef = useRef(null);
  const historyDropdownRef = useRef(null);

  // Dictionary Autocomplete Suggest State & Refs
  const dictInputId = useId();
  const dictListboxId = useId();
  const [suggestions, setSuggestions] = useState([]);
  const [isSuggestOpen, setIsSuggestOpen] = useState(false);
  const [activeSuggestIdx, setActiveSuggestIdx] = useState(-1);
  const suggestContainerRef = useRef(null);
  const suggestAbortRef = useRef(null);
  const suggestTimerRef = useRef(null);
  const isUserTypingRef = useRef(false);

  // Close suggestions on click outside or Escape (capture phase so Escape only dismisses dropdown)
  useEffect(() => {
    if (!isSuggestOpen) return;
    const handleClickOutside = (e) => {
      if (suggestContainerRef.current && !suggestContainerRef.current.contains(e.target)) {
        setIsSuggestOpen(false);
        setActiveSuggestIdx(-1);
      }
    };
    const handleEscape = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setIsSuggestOpen(false);
        setActiveSuggestIdx(-1);
      }
    };
    document.addEventListener('pointerdown', handleClickOutside, true);
    document.addEventListener('keydown', handleEscape, true);
    return () => {
      document.removeEventListener('pointerdown', handleClickOutside, true);
      document.removeEventListener('keydown', handleEscape, true);
    };
  }, [isSuggestOpen]);

  // Debounced Pāḷi word suggestions only while actively typing in the search field
  useEffect(() => {
    if (suggestTimerRef.current) clearTimeout(suggestTimerRef.current);
    if (suggestAbortRef.current) {
      suggestAbortRef.current.abort();
      suggestAbortRef.current = null;
    }

    if (!isOpen || !isUserTypingRef.current) {
      return undefined;
    }

    const trimmed = (localInput || '').trim();
    if (trimmed.length < 2 || trimmed.includes(' ') || trimmed.startsWith('##')) {
      setSuggestions([]);
      setIsSuggestOpen(false);
      setActiveSuggestIdx(-1);
      return undefined;
    }

    suggestTimerRef.current = setTimeout(() => {
      const controller = new AbortController();
      suggestAbortRef.current = controller;
      fetchDictionarySuggestions(trimmed, { limit: 14, signal: controller.signal })
        .then((data) => {
          if (controller.signal.aborted || !isUserTypingRef.current) return;
          const list = Array.isArray(data?.suggestions) ? data.suggestions : [];
          setSuggestions(list);
          setIsSuggestOpen(list.length > 0);
          setActiveSuggestIdx(-1);
        })
        .catch(() => {});
    }, 100);

    return () => {
      if (suggestTimerRef.current) clearTimeout(suggestTimerRef.current);
      if (suggestAbortRef.current) {
        suggestAbortRef.current.abort();
        suggestAbortRef.current = null;
      }
    };
  }, [localInput, isOpen]);

  // Close history & suggest dropdowns whenever the dictionary is closed
  useEffect(() => {
    if (!isOpen) {
      setIsHistoryOpen(false);
      setIsSuggestOpen(false);
      setActiveSuggestIdx(-1);
      isUserTypingRef.current = false;
    }
  }, [isOpen]);

  // Resizable Width State (persisted in localStorage)
  const [dictWidth, setDictWidth] = useState(420);
  const [isResizing, setIsResizing] = useState(false);
  const lastResizeEndRef = useRef(0);

  const currentScript = settings?.paliScript || 'roman';
  const { openBook, openAlongside, isHeaderVisible = true, isSidebarOpen = false } = useTabs();
  const isHeaderHidden = isHeaderVisible === false && !isSidebarOpen;

  // Load saved dimensions from localStorage
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const savedW = localStorage.getItem('tipitaka_dict_dock_width_v2');
      if (savedW) {
        const parsedW = parseInt(savedW, 10);
        if (!isNaN(parsedW) && parsedW >= 260 && parsedW <= 1000) {
          setDictWidth(parsedW);
        }
      }
    } catch (e) {}
  }, []);

  // Meanings Preview Bar Collapse/Expand State (persisted in localStorage)
  const [isMeaningsExpanded, setIsMeaningsExpanded] = useState(true);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const savedMeanings = localStorage.getItem('tipitaka_dict_meanings_expanded_v2');
      if (savedMeanings !== null) {
        setIsMeaningsExpanded(savedMeanings === 'true');
      }
    } catch (e) {}
  }, []);

  const toggleMeaningsExpanded = useCallback(() => {
    setIsMeaningsExpanded((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('tipitaka_dict_meanings_expanded_v2', String(next));
      } catch (e) {}
      return next;
    });
  }, []);

  // Jump to specific meaning/entry with smooth scrolling and flash highlight
  const handleJumpToEntry = useCallback((index) => {
    const container = contentContainerRef.current;
    if (!container) return;
    const targetEl = container.querySelector(`#dict-entry-${index}`);
    if (targetEl) {
      const containerRect = container.getBoundingClientRect();
      const targetRect = targetEl.getBoundingClientRect();
      const scrollOffset = targetRect.top - containerRect.top + container.scrollTop;
      container.scrollTo({ top: Math.max(0, scrollOffset - 8), behavior: 'smooth' });

      targetEl.classList.remove('dict-entry-highlighted');
      void targetEl.offsetWidth; // force reflow
      targetEl.classList.add('dict-entry-highlighted');
      setTimeout(() => {
        targetEl.classList.remove('dict-entry-highlighted');
      }, 1600);
    }
  }, []);

  // Reset scroll position to top whenever active dictionary tab or query word changes (Task 2)
  useEffect(() => {
    if (contentContainerRef.current) {
      contentContainerRef.current.scrollTop = 0;
    }
  }, [activeDictTab, queryWord]);

  const handleTabSelect = useCallback((tabId) => {
    setDictTab(tabId);
    if (contentContainerRef.current) {
      contentContainerRef.current.scrollTop = 0;
    }
  }, [setDictTab]);

  // Dictionary tab specifications respecting custom order & enabled state
  const DICT_TABS = useMemo(() => {
    const rawTabs = [
      { id: 'dpd', label: 'DPD', desc: 'Digital Pāḷi Dictionary', count: lookupData?.counts?.dpd || 0 },
      { id: 'bold_def', label: 'Bold Def', desc: 'Bold Definitions across Tipiṭaka', count: lookupData?.counts?.bold_def || 0 },
      { id: 'abd', label: 'အဘိဓာန်', desc: 'Tipiṭaka Pāḷi-Myanmar Dictionary', count: lookupData?.counts?.abd || 0 },
	    { id: 'pts', label: 'PTS', desc: 'Pāḷi Text Society PED', count: lookupData?.counts?.pts || 0 },
      { id: 'psd', label: 'සිංහල', desc: 'Pāḷi-Sinhala Dictionary', count: lookupData?.counts?.psd || 0 },
      { id: 'sans', label: 'Sanskrit', desc: 'Apte / Monier-Williams / Edgerton', count: lookupData?.counts?.sans || 0 },
      { id: 'splitter', label: 'Splitter', desc: 'Compound Deconstructor', count: lookupData?.counts?.splitter || 0 },
    ];
    const order = dictOrder || DEFAULT_DICT_ORDER;
    const enabled = dictEnabled || DEFAULT_DICT_ENABLED;

    const tabMap = new Map(rawTabs.map((t) => [t.id, t]));
    const result = [];
    for (const id of order) {
      if (enabled[id] !== false && tabMap.has(id)) {
        result.push(tabMap.get(id));
      }
    }
    return result.length > 0 ? result : rawTabs;
  }, [lookupData, dictOrder, dictEnabled]);

  // Only display tabs that have lookup results (Task 4)
  const visibleTabs = useMemo(() => {
    return DICT_TABS.filter((t) => t.count > 0);
  }, [DICT_TABS]);

  // Auto-switch to top available tab if current tab has none (only when not actively loading)
  useEffect(() => {
    if (isLoading || isBackgroundLoading) return;

    if (visibleTabs.length > 0) {
      const hasActive = visibleTabs.some((t) => t.id === activeDictTab);
      if (!hasActive) {
        setDictTab(visibleTabs[0].id);
      }
    }
  }, [visibleTabs, isLoading, isBackgroundLoading, activeDictTab, setDictTab]);

  // Resize handler for docked/floating width (Left or Right panel)

  const startResizingWidth = useCallback(
    (startEvent) => {
      startEvent.preventDefault();
      const shiftsLayout = Boolean(isPinned && dockMode !== 'modal');
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('tipitaka:before-layout-shift', {
            detail: { source: 'dictionary-resize', shiftsLayout },
          })
        );
      }
      setIsResizing(true);
      const startX = startEvent.clientX;
      const startWidth = modalPanelRef.current?.getBoundingClientRect?.().width || dictWidth;
      const pointerTarget = startEvent.currentTarget;
      const pointerId = startEvent.pointerId;
      try {
        if (pointerId !== undefined) {
          pointerTarget?.setPointerCapture?.(pointerId);
        }
      } catch (_) {}

      const onPointerMove = (moveEvent) => {
        if (shiftsLayout && typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('tipitaka:layout-shift-resize', {
              detail: { phase: 'move', shiftsLayout: true },
            })
          );
        }
        let newWidth;
        if (dockMode === 'side' || dockMode === 'right') {
          newWidth = startWidth - (moveEvent.clientX - startX);
        } else {
          newWidth = startWidth + (moveEvent.clientX - startX);
        }
        const maxW = Math.min(950, typeof window !== 'undefined' ? window.innerWidth * 0.85 : 850);
        const clamped = Math.max(280, Math.min(newWidth, maxW));
        setDictWidth(clamped);
        try {
          localStorage.setItem('tipitaka_dict_dock_width_v2', String(clamped));
        } catch (e) {}
      };

      const onPointerUp = () => {
        setIsResizing(false);
        lastResizeEndRef.current = Date.now();
        try {
          if (pointerId !== undefined && pointerTarget?.hasPointerCapture?.(pointerId)) {
            pointerTarget.releasePointerCapture(pointerId);
          }
        } catch (_) {}
        if (shiftsLayout && typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('tipitaka:layout-shift-resize', {
              detail: { phase: 'end', shiftsLayout: true },
            })
          );
        }
        document.removeEventListener('pointermove', onPointerMove);
        document.removeEventListener('pointerup', onPointerUp);
        document.removeEventListener('pointercancel', onPointerUp);
        document.body.style.userSelect = '';
        document.body.style.cursor = '';
      };

      document.body.style.userSelect = 'none';
      document.body.style.cursor = 'col-resize';
      document.addEventListener('pointermove', onPointerMove);
      document.addEventListener('pointerup', onPointerUp);
      document.addEventListener('pointercancel', onPointerUp);
    },
    [dictWidth, dockMode, isPinned]
  );

  // Synchronize local input with context display word ONLY when an external lookup occurs
  useEffect(() => {
    if (displayWord || queryWord) {
      isUserTypingRef.current = false;
      setIsSuggestOpen(false);
      setActiveSuggestIdx(-1);
      setLocalInput(displayWord || queryWord || '');
    }
  }, [queryWord, displayWord]);

  // Dedicated instant clear handler
  const handleClearInput = useCallback((e) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    isUserTypingRef.current = false;
    setSuggestions([]);
    setIsSuggestOpen(false);
    setActiveSuggestIdx(-1);
    setLocalInput('');
    if (clearDictionaryInput) {
      clearDictionaryInput();
    } else {
      setDisplayWord('');
    }
  }, [clearDictionaryInput, setDisplayWord]);

  // Focus search input on desktop open only (avoid auto-keyboard and auto-highlight on mobile)
  useEffect(() => {
    if (!isOpen) return;
    const isTouch = typeof window !== 'undefined' && ('ontouchstart' in window || navigator.maxTouchPoints > 0);
    if (isTouch) return;
    const timer = setTimeout(() => {
      inputRef.current?.focus({ preventScroll: true });
    }, 80);
    return () => clearTimeout(timer);
  }, [isOpen]);

  // Safe dismiss handler that stops mobile ghost click-through
  const handleSafeDismiss = useCallback((e) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    if (typeof window !== 'undefined') {
      window.__tipitaka_dict_just_closed = Date.now();
    }
    closeDictionary();
  }, [closeDictionary]);

  // Outside click listener:
  // - In modal mode: closes on pointerdown outside panel
  // - In unpinned side mode (!isPinned): closes when clicking empty space (not a word or panel/interactive control)
  // - In pinned side mode (isPinned): stays docked beside the reader
  useEffect(() => {
    if (!isOpen) {
      pointerDownInsidePanelRef.current = false;
      return;
    }

    const handlePointerDownOutside = (e) => {
      const panelEl = modalPanelRef.current;
      const insidePanel = Boolean(
        panelEl &&
          ((typeof panelEl.contains === 'function' && panelEl.contains(e.target)) ||
            (typeof e?.composedPath === 'function' && e.composedPath().includes(panelEl)))
      );
      pointerDownInsidePanelRef.current = insidePanel;

      if (dockMode !== 'modal') {
        return;
      }
      // Don't close if click is inside the dictionary panel
      if (insidePanel) {
        return;
      }
      // Don't close if clicking on an interactive trigger meant to open/toggle dictionary
      if (e.target.closest?.('[data-dict-trigger]') || e.target.closest?.('.dict-quick-btn')) {
        return;
      }
      handleSafeDismiss(e);
    };

    const handleEmptySpaceClick = (e) => {
      const startedInsidePanel = pointerDownInsidePanelRef.current;
      pointerDownInsidePanelRef.current = false;
      const sel = typeof window !== 'undefined' ? window.getSelection()?.toString() || '' : '';
      if (
        shouldDismissUnpinnedDictionaryOnClick(e, {
          isOpen,
          isPinned,
          dockMode,
          panelEl: modalPanelRef.current,
          selectionText: sel,
          lastResizeEndTime: lastResizeEndRef.current,
          startedInsidePanel,
        })
      ) {
        // Already running in bubble-phase `click`: close immediately without setting
        // `__tipitaka_dict_just_closed` so the user's very next word click works right away.
        closeDictionary({ suppressGhostClick: false });
      }
    };

    const timer = setTimeout(() => {
      document.addEventListener('pointerdown', handlePointerDownOutside, true);
      if (!isPinned && dockMode !== 'modal') {
        document.addEventListener('click', handleEmptySpaceClick, false);
      }
    }, 60);

    return () => {
      clearTimeout(timer);
      pointerDownInsidePanelRef.current = false;
      document.removeEventListener('pointerdown', handlePointerDownOutside, true);
      document.removeEventListener('click', handleEmptySpaceClick, false);
    };
  }, [isOpen, isPinned, dockMode, handleSafeDismiss, closeDictionary]);

  // Register global window.playAudio for inline DPD audio buttons (Fix 3) - singleton + dedupe to prevent double 206
  useEffect(() => {
    window.playAudio = function (headword, buttonElement) {
      if (!headword) return;
      const now = Date.now();
      // Dedupe: inline onclick + delegated handler both fire (~0-50ms apart) → keep only first
      if (
        window._lastAudioPlay &&
        window._lastAudioPlay.headword === headword &&
        now - window._lastAudioPlay.time < 800
      ) {
        return;
      }
      window._lastAudioPlay = { headword, time: now };

      // Stop any currently playing audio (prevents overlap/echo)
      if (window._currentAudio) {
        try {
          window._currentAudio.pause();
          window._currentAudio.currentTime = 0;
        } catch (e) {}
        window._currentAudio = null;
      }

      const gender = 'male';
      const baseUrl = 'https://www.dpdict.net/audio/';
      const audioUrl = `${baseUrl}${encodeURIComponent(headword)}?gender=${gender}`;
      const audio = new Audio(audioUrl);
      window._currentAudio = audio;

      audio.addEventListener('ended', () => {
        if (window._currentAudio === audio) window._currentAudio = null;
      });
      audio.addEventListener('error', () => {
        if (window._currentAudio === audio) window._currentAudio = null;
        if (buttonElement) {
          buttonElement.innerHTML = `
            <svg viewBox="0 0 24 24" width="14px" height="14px" fill="none" stroke="currentColor" stroke-width="2" class="text-rose-500 inline-block">
              <line x1="18" y1="6" x2="6" y2="18"></line>
              <line x1="6" y1="6" x2="18" y2="18"></line>
            </svg>
          `;
          buttonElement.classList.add('disabled');
          buttonElement.style.pointerEvents = 'none';
          buttonElement.title = 'Audio not found';
          buttonElement.removeAttribute('onclick');
        }
      });

      audio.play().catch((err) => {
        if (window._currentAudio === audio) window._currentAudio = null;
        console.warn('Audio play failed:', err);
      });
    };

    return () => {
      try {
        if (window._currentAudio) {
          window._currentAudio.pause();
          window._currentAudio = null;
        }
        delete window.playAudio;
        delete window._lastAudioPlay;
        delete window._currentAudio;
      } catch (e) {}
    };
  }, []);

  // Touch Gesture Handling: Horizontal Swipe between available Tabs (Task 7: swipe down disabled)
  const touchStartRef = useRef({ x: 0, y: 0, time: 0, isHeader: false });


  const handleTouchStart = useCallback((e) => {
    if (e.touches.length !== 1) return;
    const touch = e.touches[0];
    const target = e.target;
    // Don't intercept touches inside inputs or resizer
    if (target.closest('input, textarea, select, .dict-resizer-handle')) return;

    const isHeader = Boolean(target.closest('.dict-header-bar, .dict-tabs-bar'));
    touchStartRef.current = {
      x: touch.clientX,
      y: touch.clientY,
      time: Date.now(),
      isHeader,
    };
  }, []);

  const handleTouchEnd = useCallback((e) => {
    if (e.changedTouches.length !== 1) return;
    const touch = e.changedTouches[0];
    const start = touchStartRef.current;
    const deltaX = touch.clientX - start.x;
    const deltaY = touch.clientY - start.y;
    const duration = Date.now() - start.time;

    // Only handle quick gestures (< 600ms)
    if (duration > 600) return;

    const absX = Math.abs(deltaX);
    const absY = Math.abs(deltaY);

    // Horizontal swipe gesture to switch dictionary tabs among tabs that have results
    if (absX > 45 && absX > absY * 1.3 && visibleTabs.length > 1) {
      const tabIds = visibleTabs.map((t) => t.id);
      const currentIndex = tabIds.indexOf(activeDictTab);
      if (currentIndex !== -1) {
        if (deltaX < 0) {
          // Swipe Left -> Next tab (looping)
          const nextIndex = (currentIndex + 1) % tabIds.length;
          handleTabSelect(tabIds[nextIndex]);
        } else {
          // Swipe Right -> Prev tab (looping)
          const prevIndex = (currentIndex - 1 + tabIds.length) % tabIds.length;
          handleTabSelect(tabIds[prevIndex]);
        }
      }
    }
  }, [activeDictTab, handleTabSelect, visibleTabs]);

  const handleSelectSuggestion = useCallback((word) => {
    if (!word) return;
    isUserTypingRef.current = false;
    setIsSuggestOpen(false);
    setActiveSuggestIdx(-1);
    setLocalInput(word);
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
    inputRef.current?.blur();
    performLookup(word, true);
  }, [performLookup]);

  // Handle word search submission
  const handleSearchSubmit = (e) => {
    if (e) e.preventDefault();
    isUserTypingRef.current = false;
    setIsSuggestOpen(false);
    setActiveSuggestIdx(-1);
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
    inputRef.current?.blur();
    if (localInput.trim()) {
      performLookup(localInput.trim(), true);
    }
  };

  // Intercept clicks inside definitions (DPD buttons, inflection loader, auto-collapse, word jump)
  const handleContentClick = useCallback(
    async (e) => {
      // 0. Handle DPD button-box toggle play button
      const toggleBtn = e.target.closest('.dpd-toggle-play-btn');
      if (toggleBtn) {
        e.preventDefault();
        e.stopPropagation();

        const container = toggleBtn.closest('section.dp9, div.dp9, .dict-entry-item') || toggleBtn.parentElement;
        const buttonBox =
          (toggleBtn.nextElementSibling &&
            (toggleBtn.nextElementSibling.classList.contains('button-box') ||
              toggleBtn.nextElementSibling.classList.contains('button_box'))
            ? toggleBtn.nextElementSibling
            : null) ||
          (toggleBtn.parentElement?.nextElementSibling &&
            (toggleBtn.parentElement.nextElementSibling.classList.contains('button-box') ||
              toggleBtn.parentElement.nextElementSibling.classList.contains('button_box'))
            ? toggleBtn.parentElement.nextElementSibling
            : null) ||
          container?.querySelector('.button-box, .button_box');

        if (buttonBox) {
          const isCurrentlyCollapsed = buttonBox.classList.contains('dpd-collapsed');
          if (isCurrentlyCollapsed) {
            buttonBox.classList.remove('dpd-collapsed');
            toggleBtn.classList.add('active');
            toggleBtn.setAttribute('title', 'Hide buttons');
            toggleBtn.setAttribute('aria-expanded', 'true');

            // Task 1: Auto-show "grammar" content (or root_info if root entry)
            if (container) {
              const grammarBtn =
                container.querySelector('a.dpd-button[data-target^="grammar_"], a.button[data-target^="grammar_"]') ||
                container.querySelector('a.dpd-button[data-target^="root_info_"], a.button[data-target^="root_info_"]');
              if (grammarBtn) {
                const targetId = grammarBtn.getAttribute('data-target');
                const targetDiv = container.querySelector(`#${CSS.escape(targetId)}`) || document.getElementById(targetId);
                if (targetDiv) {
                  targetDiv.classList.remove('hidden');
                  grammarBtn.classList.add('active');
                }
              }
            }
          } else {
            buttonBox.classList.add('dpd-collapsed');
            toggleBtn.classList.remove('active');
            toggleBtn.setAttribute('title', 'Toggle buttons');
            toggleBtn.setAttribute('aria-expanded', 'false');

            // Collapse any open drawers/tables in this entry
            if (container) {
              const allContentDivs = container.querySelectorAll(
                '[id^="grammar_"], [id^="examples_"], [id^="declension_"], [id^="conjugation_"], [id^="family_"], [id^="feedback_"], div.content'
              );
              allContentDivs.forEach((d) => d.classList.add('hidden'));

              const allButtons = container.querySelectorAll('a.dpd-button, a.button');
              allButtons.forEach((b) => b.classList.remove('active'));
            }
          }
        }
        return;
      }

      // 1. Handle Audio play button clicks — neutralize inline onclick + delegated double-fire
      const playBtn = e.target.closest('a.dpd-button.play, button.play, a.play');
      if (playBtn) {
        e.preventDefault();
        e.stopPropagation();
        // Capture headword before removing inline handler
        const onclickAttr = playBtn.getAttribute('onclick') || '';
        const match = onclickAttr.match(/playAudio\(['"]([^'"]+)['"]/);
        const headword = match ? match[1] : queryWord;
        // Remove inline onclick so future clicks go only through delegated path (prevents recurring double)
        if (playBtn.hasAttribute('onclick')) {
          playBtn.removeAttribute('onclick');
        }
        if (typeof window.playAudio === 'function' && headword) {
          window.playAudio(headword, playBtn);
        }
        return;
      }

      // 2. Handle DPD interactive button clicks (grammar, examples, declension, conjugation, families, fb)
      const buttonEl = e.target.closest('a.dpd-button, a.button, button[data-target]');
      if (buttonEl) {
        e.preventDefault();
        e.stopPropagation();

        const targetId = buttonEl.getAttribute('data-target');
        if (!targetId) return;

        // Find enclosing entry container (div.dpd or section.dp9)
        const entryEl =
          buttonEl.closest('div.dpd') ||
          buttonEl.closest('section.dp9') ||
          buttonEl.closest('.dict-entry-box') ||
          contentContainerRef.current;

        const targetDiv = entryEl?.querySelector(`#${CSS.escape(targetId)}`) || document.getElementById(targetId);
        if (!targetDiv) return;

        const isCurrentlyHidden = targetDiv.classList.contains('hidden');

        // Fix 4: Auto-collapse all other button data in this entry so user doesn't need to scroll up and down
        if (entryEl) {
          const allContentDivs = entryEl.querySelectorAll(
            '[id^="grammar_"], [id^="examples_"], [id^="declension_"], [id^="conjugation_"], [id^="family_"], [id^="feedback_"], div.content'
          );
          allContentDivs.forEach((d) => {
            if (d !== targetDiv) {
              d.classList.add('hidden');
            }
          });

          const allButtons = entryEl.querySelectorAll('a.dpd-button, a.button');
          allButtons.forEach((b) => {
            if (b !== buttonEl) {
              b.classList.remove('active');
            }
          });
        }

        // Toggle state of clicked button & content
        if (isCurrentlyHidden) {
          // Fix 2: Fetch and render inflection table (Dual display: Converted Script + Roman Pāḷi)
          if (
            (targetId.startsWith('declension_') || targetId.startsWith('conjugation_')) &&
            (targetDiv.innerHTML.trim().length < 10 || targetDiv.innerHTML.includes('Loading'))
          ) {
            targetDiv.innerHTML = '<div class="p-3 text-xs text-[var(--text-muted)] animate-pulse">Loading inflection table...</div>';
            targetDiv.classList.remove('hidden');
            buttonEl.classList.add('active');

            try {
              const res = await fetchDictionaryInflection(targetId);
              if (res && res.html) {
                let finalInfHtml = res.html;

                // Fix 2: Dual Inflection Table Display (Converted Script on top, Roman Pāḷi below)
                if (currentScript && currentScript !== 'roman') {
                  const tempContainer = document.createElement('div');
                  tempContainer.innerHTML = res.html;

                  const origTable = tempContainer.querySelector('table.inflection');
                  if (origTable) {
                    const roTableHtml = `
                      <div class="mt-4 pt-3 border-t border-[var(--border-color)]">
                        <div class="text-xs font-bold text-center text-amber-600 dark:text-amber-400 uppercase tracking-wider mb-2">
                          Inflection in Roman Pāḷi
                        </div>
                        ${origTable.outerHTML}
                      </div>
                    `;

                    // Transliterate cells of the top table
                    const cells = origTable.querySelectorAll('td');
                    cells.forEach((cell) => {
                      const rawCellHtml = cell.innerHTML.replace(/<\/b>ṃ/g, 'ṃ</b>').replace(/<\/?b>/g, '');
                      const parts = rawCellHtml.split(/<br\s*\/?>/i);
                      const convertedParts = parts.map((part) => {
                        const cleanPart = part.replace(/<[^>]+>/g, '').trim();
                        if (!cleanPart) return part;
                        const converted = convertPaliScript(cleanPart, currentScript);
                        return `<b>${converted}</b>`;
                      });
                      cell.innerHTML = convertedParts.join('<br>');
                    });

                    finalInfHtml = tempContainer.innerHTML + roTableHtml;
                  }
                }

                targetDiv.innerHTML = finalInfHtml;

                // Highlight matching search word across both tables
                if (queryWord) {
                  highlightInflections(queryWord, targetDiv, currentScript);
                }
              } else {
                targetDiv.innerHTML = '<div class="p-2.5 text-xs text-rose-500">Inflection table not available.</div>';
              }
            } catch (err) {
              targetDiv.innerHTML = `<div class="p-2.5 text-xs text-rose-500">Failed to load: ${err.message}</div>`;
            }
          } else {
            targetDiv.classList.remove('hidden');
            buttonEl.classList.add('active');
          }

          // Smoothly scroll target content into view
          setTimeout(() => {
            targetDiv.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          }, 30);
        } else {
          targetDiv.classList.add('hidden');
          buttonEl.classList.remove('active');
        }
        return;
      }

      // 3. Handle external & feedback links (e.g. Google Forms, mailto, GitHub releases, sutta links)
      const externalLink = e.target.closest('a[href^="http"], a[href^="https"], a[href^="mailto"], a.link, a.dpd-link');
      if (externalLink) {
        return;
      }

      // 3.4 Handle clicks inside Meaning Jump bar (prevent accidental word lookup and jump cleanly)
      const jumpBar = e.target.closest('.dict-meanings-jump-bar');
      if (jumpBar) {
        const summaryRow = e.target.closest('.dict-summary-row, [data-entry-index]');
        if (summaryRow) {
          e.preventDefault();
          e.stopPropagation();
          const entryIdx = summaryRow.getAttribute('data-entry-index');
          if (entryIdx !== null) {
            handleJumpToEntry(parseInt(entryIdx, 10));
          }
          return;
        }
        // If clicked on any button or anchor in jumpBar, let it handle itself
        if (e.target.closest('button, a')) {
          return;
        }
        // Non-interactive background or text clicked inside jump bar: prevent word lookup
        e.stopPropagation();
        return;
      }

      // 3.5 Handle summary jump links & anchor jumps (e.g. #dict-entry-1, #brahma_1, data-jump-index)
      const summaryOrAnchor = e.target.closest('a.summary-link, a.summary-jump-arrow, [data-jump-index], a[href^="#"]');
      if (summaryOrAnchor) {
        const jumpIdxAttr = summaryOrAnchor.getAttribute('data-jump-index');
        if (jumpIdxAttr !== null) {
          e.preventDefault();
          e.stopPropagation();
          handleJumpToEntry(parseInt(jumpIdxAttr, 10));
          return;
        }
        const href = summaryOrAnchor.getAttribute('href');
        if (href && href.startsWith('#')) {
          e.preventDefault();
          e.stopPropagation();
          const targetId = href.slice(1);
          if (targetId.startsWith('dict-entry-')) {
            const idx = parseInt(targetId.replace('dict-entry-', ''), 10);
            if (!isNaN(idx)) {
              handleJumpToEntry(idx);
              return;
            }
          }
          const targetEl =
            contentContainerRef.current?.querySelector(`#${CSS.escape(targetId)}`) ||
            contentContainerRef.current?.querySelector(`[data-anchor="${CSS.escape(targetId)}"]`) ||
            document.getElementById(targetId);
          if (targetEl && contentContainerRef.current) {
            const container = contentContainerRef.current;
            const containerRect = container.getBoundingClientRect();
            const targetRect = targetEl.getBoundingClientRect();
            const scrollOffset = targetRect.top - containerRect.top + container.scrollTop;
            container.scrollTo({ top: Math.max(0, scrollOffset - 8), behavior: 'smooth' });
            targetEl.classList.remove('dict-entry-highlighted');
            void targetEl.offsetWidth;
            targetEl.classList.add('dict-entry-highlighted');
            setTimeout(() => {
              targetEl.classList.remove('dict-entry-highlighted');
            }, 1600);
            return;
          }
        }
      }

      // 4. Handle clicks on clickable terms / jumps inside definitions (Explicit jump links)
      const jumpLink = e.target.closest('a.jump, span.p1w, span.p2w, span.p3w, span.pp1w, span.pp2w, span.pm1w, span.pm2w, .dec-term, b.epd, .epd');
      if (jumpLink) {
        const pointerWord = extractWordFromPointerEvent(e);
        const rawText = (jumpLink.textContent || '').trim().replace(/\s+\d+(?:\.\d+)*\s*$/, '');
        const candidateText =
          rawText && rawText.split(/\s+/).length > 1 && pointerWord
            ? pointerWord
            : rawText || pointerWord;
        if (candidateText) {
          const cleanWord = cleanDictionaryQuery(candidateText);
          if (cleanWord && (cleanWord.length >= 2 || /\p{L}/u.test(cleanWord))) {
            e.preventDefault();
            e.stopPropagation();
            if (e.nativeEvent) {
              e.nativeEvent.__tpoWordClicked = true;
              e.nativeEvent.__tpoInsideDictPanel = true;
            }
            e.__tpoWordClicked = true;
            e.__tpoInsideDictPanel = true;
            if (typeof window !== 'undefined') {
              try {
                window.getSelection()?.removeAllRanges?.();
              } catch (_) {}
            }
            performLookup(cleanWord, true);
            return;
          }
        }
      }

      // 5. Handle clicking ANY word inside the dictionary text results
      // Don't trigger if clicked inside interactive controls (buttons, inputs, links with href, resizers, feedback, jump bar)
      if (
        e.target.closest(
          'button, input, a[href], a.dpd-button, a.button, select, option, .dict-resizer-handle, .play, .dpd-button, [id^="feedback_"], .feedback, .dict-meanings-jump-bar, .dict-summary-row, .bold-def-nonlookup'
        )
      ) {
        return;
      }

      const downPos = contentPointerDownRef.current;
      contentPointerDownRef.current = null;
      const pointerMoved =
        downPos &&
        typeof e.clientX === 'number' &&
        typeof e.clientY === 'number' &&
        Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y) > 6;

      if (pointerMoved) {
        const selNow = typeof window !== 'undefined' ? window.getSelection()?.toString()?.trim() : '';
        if (selNow && selNow.length > 1) {
          return;
        }
      }

      const clickedWord = extractWordFromPointerEvent(e);
      const cleanClicked = clickedWord ? cleanDictionaryQuery(clickedWord) : '';
      if (cleanClicked && (cleanClicked.length >= 2 || /\p{L}/u.test(cleanClicked))) {
        e.preventDefault();
        e.stopPropagation();
        if (e.nativeEvent) {
          e.nativeEvent.__tpoWordClicked = true;
          e.nativeEvent.__tpoInsideDictPanel = true;
        }
        e.__tpoWordClicked = true;
        e.__tpoInsideDictPanel = true;
        if (typeof window !== 'undefined') {
          try {
            window.getSelection()?.removeAllRanges?.();
          } catch (_) {}
        }
        performLookup(cleanClicked, true);
      }
    },
    [queryWord, currentScript, performLookup, handleJumpToEntry]
  );

  // Active results list for current tab
  const currentTabResults = useMemo(() => {
    if (!lookupData) return [];
    if (activeDictTab === 'dpd') return lookupData.dpd || [];
    if (activeDictTab === 'bold_def') return lookupData.bold_def || [];
    if (activeDictTab === 'pts') return lookupData.pts || [];
    if (activeDictTab === 'abd') return lookupData.abd || [];
    if (activeDictTab === 'psd') return lookupData.psd || [];
    if (activeDictTab === 'sans') return lookupData.sans || [];
    if (activeDictTab === 'splitter') return lookupData.splitter || [];
    return [];
  }, [lookupData, activeDictTab]);

  const shouldCloseOnOpen = useCallback(
    () => shouldCloseDictOnReaderOpen({ dockMode, isPinned }),
    [dockMode, isPinned]
  );

  const buildBoldOpts = useCallback(
    (item) => buildBoldPassageOpenOpts(item, queryWord),
    [queryWord]
  );

  const handleOpenBoldPassage = useCallback((item) => {
    if (!item?.book_code) return;
    if (typeof window !== 'undefined') {
      window.__tpoModalClosedAt = Date.now();
    }
    openBook(item.book_code, buildBoldOpts(item));
    if (shouldCloseOnOpen()) {
      closeDictionary();
    }
  }, [openBook, buildBoldOpts, shouldCloseOnOpen, closeDictionary]);

  const handleOpenBoldAlongside = useCallback((item) => {
    if (!item?.book_code) return;
    if (typeof window !== 'undefined') {
      window.__tpoModalClosedAt = Date.now();
    }
    const opts = buildBoldOpts(item);
    if (typeof openAlongside === 'function') {
      openAlongside(item.book_code, opts);
    } else {
      openBook(item.book_code, opts);
    }
    if (shouldCloseOnOpen()) {
      closeDictionary();
    }
  }, [openAlongside, openBook, buildBoldOpts, shouldCloseOnOpen, closeDictionary]);

  if (!isOpen) return null;

  const renderInnerContent = () => (
    <>
      {/* Resizer handle on left edge (when docked/floating right/side) */}
      {(dockMode === 'side' || dockMode === 'right') && (
        <div
          className={`dict-resizer-handle dict-resizer-handle-left ${isResizing ? 'resizing' : ''}`}
          onPointerDown={startResizingWidth}
          title="Drag to resize dictionary panel width"
        />
      )}

      {/* Resizer handle on right edge (when docked/floating left) */}
      {dockMode === 'left' && (
        <div
          className={`dict-resizer-handle dict-resizer-handle-right ${isResizing ? 'resizing' : ''}`}
          onPointerDown={startResizingWidth}
          title="Drag to resize dictionary panel width"
        />
      )}

      {/* ========================================================= */}
      {/* Streamlined Dictionary Header & Search Bar */}
      {/* ========================================================= */}
      <div className="dict-header-bar bg-[var(--bg-secondary)] pt-2 sm:pt-2.5 px-2 sm:px-2.5 pb-0 flex items-center gap-1.5 sm:gap-2 shrink-0 select-none">

        {/* Previous Lookup & History Controls */}
        <div className="relative flex items-center bg-[var(--bg-card)] border border-[var(--border-color)] rounded-xl p-0.5 shrink-0 shadow-2xs">
          <button
            type="button"
            onClick={goBack}
            disabled={historyIndex <= 0}
            className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] disabled:opacity-30 disabled:pointer-events-none transition cursor-pointer"
            title="Previous lookup (Back)"
            aria-label="Previous lookup"
          >
            <ArrowLeft size={14} />
          </button>
          <button
            ref={historyBtnRef}
            type="button"
            onClick={() => {
              setIsSuggestOpen(false);
              setActiveSuggestIdx(-1);
              setIsHistoryOpen((prev) => !prev);
            }}
            className={`p-1.5 rounded-lg transition cursor-pointer ${
              isHistoryOpen
                ? 'text-[var(--accent)] bg-[var(--accent-light)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)]'
            }`}
            title="Lookup history"
            aria-label="Lookup history"
            aria-expanded={isHistoryOpen}
          >
            <History size={14} />
          </button>

          {/* History Dropdown Menu */}
          {isHistoryOpen && (
            <div
              ref={historyDropdownRef}
              className="absolute left-0 top-full mt-1.5 w-64 max-w-[calc(100vw-2rem)] bg-[var(--bg-card)] border border-[var(--border-color)] rounded-xl shadow-xl overflow-hidden z-50 text-xs animate-in fade-in zoom-in-95 duration-100"
            >
              <div className="flex items-center justify-between px-3 py-2 border-b border-[var(--border-color)] bg-[var(--bg-secondary)] select-none">
                <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                  <History size={13} className="text-[var(--accent)]" />
                  <span>Recent Lookups</span>
                  {lookupHistory && lookupHistory.length > 0 && (
                    <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-[var(--accent-light)] text-[var(--accent)] font-bold">
                      {lookupHistory.length}
                    </span>
                  )}
                </div>
                {lookupHistory && lookupHistory.length > 0 && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      clearLookupHistory();
                    }}
                    className="flex items-center gap-1 text-[11px] text-[var(--text-muted)] hover:text-rose-600 dark:hover:text-rose-400 p-1 rounded hover:bg-[var(--bg-card)] transition cursor-pointer"
                    title="Clear lookup history"
                  >
                    <Trash2 size={12} />
                    <span>Clear</span>
                  </button>
                )}
              </div>

              <div className="max-h-60 overflow-y-auto divide-y divide-[var(--border-color)]/40">
                {!lookupHistory || lookupHistory.length === 0 ? (
                  <div className="px-4 py-6 text-center text-[var(--text-muted)] flex flex-col items-center gap-1.5 select-none">
                    <History size={18} className="opacity-35" />
                    <span>No recent lookup words</span>
                  </div>
                ) : (
                  lookupHistory.map((word, idx) => {
                    const isCurrent =
                      (displayWord && word.toLowerCase() === displayWord.toLowerCase()) ||
                      (queryWord && word.toLowerCase() === queryWord.toLowerCase());
                    const scriptDisplay =
                      currentScript && currentScript !== 'roman'
                        ? convertPaliScript(word, currentScript)
                        : word;

                    return (
                      <div
                        key={`${word}-${idx}`}
                        className={`group flex items-center justify-between px-3 py-2 cursor-pointer transition select-none ${
                          isCurrent
                            ? 'bg-[var(--accent-light)]/60 text-[var(--accent)] font-semibold'
                            : 'hover:bg-[var(--bg-secondary)] text-[var(--text-primary)]'
                        }`}
                        onClick={() => {
                          performLookup(word, true);
                          setIsHistoryOpen(false);
                        }}
                      >
                        <div className="flex items-center gap-2 min-w-0 flex-1 pr-2">
                          <Clock
                            size={12}
                            className={`shrink-0 ${
                              isCurrent ? 'text-[var(--accent)]' : 'text-[var(--text-muted)] opacity-60'
                            }`}
                          />
                          <span className="truncate font-medium" title={word}>
                            {scriptDisplay}
                          </span>
                          {currentScript && currentScript !== 'roman' && scriptDisplay !== word && (
                            <span className="text-[10px] text-[var(--text-muted)] truncate shrink-0">
                              ({word})
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            removeLookupHistoryItem(word);
                          }}
                          className="opacity-0 group-hover:opacity-100 p-1 rounded text-[var(--text-muted)] hover:text-rose-600 hover:bg-[var(--bg-card)] transition shrink-0"
                          title="Remove from history"
                          aria-label={`Remove ${word} from history`}
                        >
                          <X size={12} />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>

        {/* Input Field with Dictionary Icon & Autocomplete Suggestions */}
        <search ref={suggestContainerRef} className="relative flex-1 min-w-0">
          <form onSubmit={handleSearchSubmit} className="relative">
            <label htmlFor={dictInputId} className="sr-only">
              Search Pāḷi dictionary
            </label>
            <BookSearch size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--accent)] pointer-events-none" aria-hidden="true" />
            <input
              id={dictInputId}
              name="w"
              ref={inputRef}
              type="search"
              inputMode="search"
              enterKeyHint="search"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={isSuggestOpen && suggestions.length > 0}
              aria-controls={dictListboxId}
              aria-activedescendant={
                isSuggestOpen && activeSuggestIdx >= 0 && suggestions[activeSuggestIdx]
                  ? `${dictListboxId}-opt-${activeSuggestIdx}`
                  : undefined
              }
              value={localInput}
              onChange={(e) => {
                const raw = e.target.value;
                const isDeleting = raw.length < localInput.length;
                let finalVal = raw;
                if (!isDeleting) {
                  const hasNonLatin = /[^\u0000-\u024F\u1E00-\u1EFF\s\d\p{P}]/u.test(raw);
                  finalVal = hasNonLatin ? raw : typeVelthuis(raw);
                }
                isUserTypingRef.current = true;
                setIsHistoryOpen(false);
                setLocalInput(finalVal);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent?.isComposing || e.isComposing || e.keyCode === 229) {
                  return;
                }
                const suggestVisible = isSuggestOpen && suggestions.length > 0;
                if (e.key === 'ArrowDown' && suggestVisible) {
                  e.preventDefault();
                  setActiveSuggestIdx((prev) => (prev + 1) % suggestions.length);
                  return;
                }
                if (e.key === 'ArrowUp' && suggestVisible) {
                  e.preventDefault();
                  setActiveSuggestIdx((prev) => (prev <= 0 ? suggestions.length - 1 : prev - 1));
                  return;
                }
                if (e.key === 'Escape' && suggestVisible) {
                  e.preventDefault();
                  e.stopPropagation();
                  setIsSuggestOpen(false);
                  setActiveSuggestIdx(-1);
                  return;
                }
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (suggestVisible && activeSuggestIdx >= 0 && suggestions[activeSuggestIdx]) {
                    handleSelectSuggestion(suggestions[activeSuggestIdx].word);
                  } else {
                    handleSearchSubmit(e);
                  }
                }
              }}
              placeholder="Dictionary - multi words & 17 pāḷi scripts input accepted"
              className="dict-search-input w-full bg-[var(--bg-card)] border border-[var(--border-color)] rounded-xl py-1.5 sm:py-2 pl-9 pr-8 text-base sm:text-sm outline-none focus:border-[var(--accent)] text-[var(--text-primary)] shadow-2xs transition"
            />
            {localInput && (
              <button
                type="button"
                onMouseDown={handleClearInput}
                onTouchStart={handleClearInput}
                onPointerDown={handleClearInput}
                onClick={handleClearInput}
                className="absolute right-1 top-1/2 -translate-y-1/2 w-7 h-7 flex items-center justify-center rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] active:bg-[var(--bg-secondary)] cursor-pointer touch-manipulation z-20"
                title="Clear input"
                aria-label="Clear input"
              >
                <X size={14} />
              </button>
            )}
          </form>

          {isSuggestOpen && suggestions.length > 0 && (
            <ul
              id={dictListboxId}
              role="listbox"
              aria-label="Dictionary word suggestions"
              className="absolute left-0 right-0 top-full mt-1.5 max-h-72 overflow-y-auto overscroll-contain bg-[var(--bg-card)] border border-[var(--border-color)] rounded-xl shadow-xl z-50 divide-y divide-[var(--border-color)]/40"
            >
              {suggestions.map((item, idx) => {
                const isActive = idx === activeSuggestIdx;
                const scriptWord =
                  currentScript && currentScript !== 'roman'
                    ? convertPaliScript(item.word, currentScript) || item.word
                    : item.word;
                return (
                  <li
                    key={`${item.word}-${idx}`}
                    id={`${dictListboxId}-opt-${idx}`}
                    role="option"
                    aria-selected={isActive}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseEnter={() => setActiveSuggestIdx(idx)}
                    onClick={() => handleSelectSuggestion(item.word)}
                    className={`min-h-[40px] px-3 py-2 cursor-pointer transition select-none flex flex-col justify-center gap-0.5 ${
                      isActive
                        ? 'bg-[var(--accent-light)] text-[var(--accent)]'
                        : 'hover:bg-[var(--bg-secondary)] text-[var(--text-primary)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 min-w-0">
                      <div className="flex items-center gap-1.5 min-w-0 truncate">
                        <span className="font-semibold text-xs sm:text-sm truncate">
                          {scriptWord}
                        </span>
                        {currentScript && currentScript !== 'roman' && scriptWord !== item.word && (
                          <span className="text-[11px] text-[var(--text-muted)] truncate shrink-0">
                            ({item.word})
                          </span>
                        )}
                      </div>
                      {item.isExact && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-[var(--accent-light)] text-[var(--accent)] font-bold shrink-0">
                          Exact
                        </span>
                      )}
                    </div>
                    {item.preview && (
                      <div className="text-[11px] text-[var(--text-muted)] truncate">
                        {item.preview}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </search>

        {/* Pin / Unpin Side Panel Toggle (Desktop Left/Right Dock only) */}
        {dockMode !== 'modal' && typeof togglePinned === 'function' && (
          <button
            type="button"
            onClick={togglePinned}
            aria-pressed={isPinned}
            className={`hidden md:inline-flex items-center justify-center p-1.5 sm:p-2 rounded-xl border text-xs font-medium shadow-2xs transition cursor-pointer shrink-0 ${
              isPinned
                ? 'bg-[var(--accent-light)] text-[var(--accent)] border-[var(--accent)]'
                : 'bg-[var(--bg-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] border-[var(--border-color)]'
            }`}
            title={
              isPinned
                ? 'Unpin panel (float above text without shifting columns)'
                : 'Pin panel beside text (resizes reader columns)'
            }
            aria-label={isPinned ? 'Unpin dictionary panel' : 'Pin dictionary panel beside text'}
          >
            {isPinned ? <PinOff size={14} /> : <Pin size={14} />}
          </button>
        )}

        {/* Close Button */}
        <button
          type="button"
          onClick={handleSafeDismiss}
          className="flex items-center px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-xl text-[var(--text-secondary)] hover:text-[var(--text-primary)] bg-[var(--bg-card)] hover:bg-[var(--bg-secondary)] border border-[var(--border-color)] text-xs font-medium shadow-2xs transition cursor-pointer shrink-0"
          title="Close dictionary (Esc)"
          aria-label="Close dictionary"
        >
          <span>Close</span>
        </button>
      </div>

      {/* ========================================================= */}
      {/* Dictionary Switcher Tabs Bar (Only display tabs with results - Task 4) */}
      {/* ========================================================= */}
      {(visibleTabs.length > 0 || queryWord) && (
        <div className="dict-tabs-bar px-3 py-1.5 bg-[var(--bg-secondary)] flex items-center gap-1.5 overflow-x-auto no-scrollbar shrink-0 min-h-[38px]">
          {visibleTabs.map((tab) => {
            const isActive = activeDictTab === tab.id;
            const hasMatches = tab.count > 0;
            const displayCount = tab.count > 99 ? '99+' : tab.count;

            return (
              <button
                key={tab.id}
                onClick={() => handleTabSelect(tab.id)}
                className={`px-2.5 py-1 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer select-none shrink-0 transition-colors ${
                  isActive
                    ? 'bg-[var(--accent)] text-white shadow-xs'
                    : 'bg-[var(--bg-card)] text-[var(--text-primary)] border border-[var(--border-color)] hover:border-[var(--accent)]'
                }`}
                title={tab.desc}
              >
                <span>{tab.label}</span>
                {hasMatches && (
                  <span className="inline-flex items-center justify-center min-w-[22px] h-[16px] shrink-0">
                    <span
                      className={`text-[10px] px-1.5 py-0.2 rounded-full font-bold min-w-[20px] text-center leading-none inline-flex items-center justify-center ${
                        isActive ? 'bg-white/25 text-white' : 'bg-[var(--accent-light)] text-[var(--accent)]'
                      }`}
                    >
                      {displayCount}
                    </span>
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}


      {/* ========================================================= */}
      {/* Definition Content Body (Lean & Seamless without chunky borders) */}
      {/* ========================================================= */}
      <div
        ref={contentContainerRef}
        onPointerDown={(e) => {
          contentPointerDownRef.current = { x: e.clientX, y: e.clientY };
        }}
        onClick={handleContentClick}
        className="flex-1 overflow-y-auto overscroll-contain p-3 sm:p-4 space-y-2.5"
      >
        {/* Error Message */}
        {error && !isLoading && (
          <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs">
            {error}
          </div>
        )}

        {/* Background Loading for active non-DPD tab */}
        {!isLoading && currentTabResults.length === 0 && isBackgroundLoading && activeDictTab !== 'dpd' && queryWord && (
          <div className="py-12 flex flex-col items-center justify-center gap-3 text-[var(--text-muted)]">
            <div className="w-5 h-5 border-2 border-[var(--accent)] border-t-transparent rounded-full animate-spin" />
            <span className="text-xs font-medium">Loading {DICT_TABS.find((t) => t.id === activeDictTab)?.label} results for &ldquo;{queryWord}&rdquo;...</span>
          </div>
        )}

        {/* ========================================================= */}
        {/* Other Dictionaries: Jump to Meaning Bar (1, 2, 3...)      */}
        {/* ========================================================= */}
        {!isLoading && activeDictTab !== 'dpd' && activeDictTab !== 'bold_def' && currentTabResults.length > 1 && (
          <div className="dict-meanings-jump-bar mb-3 bg-[var(--bg-secondary)] border border-[var(--border-color)]/80 rounded-xl p-2.5 sm:p-3 shadow-2xs space-y-2">
            {/* Header with Meaning Count & Jump Title */}
            <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-[var(--border-color)]/50">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="text-xs font-bold uppercase tracking-wider text-[var(--accent)] flex items-center gap-1">
                  <Layers size={13} className="shrink-0" />
                  <span>Jump to meaning</span>
                </span>
                <span className="inline-flex items-center justify-center min-w-[22px] h-[16px] shrink-0">
                  <span className="text-[10px] px-1.5 py-0.2 rounded-full font-bold min-w-[20px] text-center leading-none inline-flex items-center justify-center bg-[var(--accent)] text-white">
                    {currentTabResults.length}
                  </span>
                </span>
              </div>

              {/* Quick Jump Pills (1, 2, 3...) & Toggle */}
              <div className="flex items-center gap-1 shrink-0">
                <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
                  {currentTabResults.map((_, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => handleJumpToEntry(i)}
                      className="inline-flex items-center justify-center min-w-[22px] h-[18px] rounded-full text-[10px] font-bold bg-[var(--bg-card)] hover:bg-[var(--accent)] text-[var(--text-primary)] hover:text-white border border-[var(--border-color)] hover:border-[var(--accent)] transition-all cursor-pointer shadow-2xs"
                      title={`Jump to meaning ${i + 1}`}
                    >
                      {i + 1}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={toggleMeaningsExpanded}
                  className="p-1 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-card)] transition cursor-pointer ml-1"
                  title={isMeaningsExpanded ? 'Collapse meanings preview' : 'Expand meanings preview'}
                  aria-label={isMeaningsExpanded ? 'Collapse meanings preview' : 'Expand meanings preview'}
                >
                  {isMeaningsExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                </button>
              </div>
            </div>

            {/* Meaning Quick Jump Buttons (Links to Jump to Meaning 1, 2, 3...) */}
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {currentTabResults.map((item, idx) => {
                const itemSummary = extractOtherSummaryItem(item.html, activeDictTab, item.word, idx);
                const displayHw =
                  activeDictTab === 'pts' || activeDictTab === 'splitter'
                    ? convertPaliScript(itemSummary.headword, currentScript) || itemSummary.headword
                    : itemSummary.headword;

                return (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => handleJumpToEntry(idx)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium bg-[var(--bg-card)] hover:bg-[var(--accent-light)] text-[var(--text-primary)] hover:text-[var(--accent)] border border-[var(--border-color)] hover:border-[var(--accent)] transition-all cursor-pointer shadow-2xs group"
                    title={`Jump to Meaning ${idx + 1}: ${displayHw}`}
                  >
                    <span className="inline-flex items-center justify-center min-w-[22px] h-[16px] shrink-0">
                      <span className="text-[10px] px-1.5 py-0.2 rounded-full font-bold min-w-[20px] text-center leading-none inline-flex items-center justify-center bg-[var(--accent)] text-white group-hover:scale-105 transition-transform">
                        {idx + 1}
                      </span>
                    </span>
                    <span className="font-semibold">Meaning {idx + 1}</span>
                    {itemSummary.label && (
                      <span className="text-[11px] text-[var(--text-muted)] group-hover:text-[var(--accent)]/80 max-w-[130px] truncate">
                        ({itemSummary.label})
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* At-a-glance Detailed Meanings Preview List (Expanded by default) */}
            {isMeaningsExpanded && (
              <div className="pt-2 border-t border-[var(--border-color)]/50 space-y-1.5">
                {currentTabResults.map((item, idx) => {
                  const itemSummary = extractOtherSummaryItem(item.html, activeDictTab, item.word, idx);
                  const displayHw =
                    activeDictTab === 'pts' || activeDictTab === 'splitter'
                      ? convertPaliScript(itemSummary.headword, currentScript) || itemSummary.headword
                      : itemSummary.headword;

                  return (
                    <div
                      key={idx}
                      data-entry-index={idx}
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        handleJumpToEntry(idx);
                      }}
                      className="dict-summary-row flex items-baseline justify-between gap-2 p-1.5 rounded-lg hover:bg-[var(--bg-card)] transition-colors group cursor-pointer text-sm"
                    >
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 min-w-0">
                        <span className="text-xs font-mono text-[var(--text-muted)] font-semibold shrink-0">
                          {idx + 1}.
                        </span>
                        <a
                          href={`#dict-entry-${idx}`}
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            handleJumpToEntry(idx);
                          }}
                          className="summary-link font-bold text-[var(--accent)] hover:underline whitespace-nowrap"
                          title={`Jump to Meaning ${idx + 1}`}
                        >
                          Meaning {idx + 1}: {displayHw}
                        </a>
                        {itemSummary.pos && (
                          <span className="text-[var(--text-secondary)] italic font-serif text-sm">
                            {itemSummary.pos}
                          </span>
                        )}
                        {itemSummary.snippet && (
                          <span className="text-[var(--text-primary)] text-sm leading-relaxed">
                            {itemSummary.snippet}...
                          </span>
                        )}
                      </div>
                      <span className="summary-jump-arrow text-[var(--accent)] opacity-60 group-hover:opacity-100 group-hover:translate-x-0.5 transition-all text-xs font-bold px-1 shrink-0">
                        ►
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* ========================================================= */}
        {/* Results List                                              */}
        {/* ========================================================= */}
        {!isLoading && activeDictTab === 'bold_def' && currentTabResults.length > 0 && (
          <BoldDefinitionSection
            results={currentTabResults}
            queryWord={queryWord}
            searchPrefix={lookupData?.bold_def_prefix || ''}
            currentScript={currentScript}
            onOpenPassage={handleOpenBoldPassage}
            onOpenAlongside={handleOpenBoldAlongside}
          />
        )}

        {!isLoading && activeDictTab !== 'bold_def' && currentTabResults.length > 0 && (
          <div className="space-y-3">
            {currentTabResults.map((item, idx) => {
              const rawHtml = item.html || '';
              const processedHtml = convertDictionaryEntryHtml(rawHtml, activeDictTab, currentScript);

              // Extract item headword for anchor
              const s =
                activeDictTab === 'dpd'
                  ? extractDpdSummaryItem(rawHtml, item.word)
                  : extractOtherSummaryItem(rawHtml, activeDictTab, item.word, idx);
              const itemHw = s.headword;
              const lemmaAnchor = itemHw ? itemHw.toLowerCase().replace(/\s+/g, '_') : '';

              return (
                <div
                  key={idx}
                  id={`dict-entry-${idx}`}
                  data-anchor={lemmaAnchor}
                  className="dict-entry-item pb-3 mb-3 border-b border-[var(--border-color)]/30 last:border-b-0 last:pb-0 last:mb-0 transition-colors"
                >
                  {/* Anchor for lemma hash e.g. #brahma_1 */}
                  {lemmaAnchor && <span id={lemmaAnchor} className="sr-only" />}

                  {/* Entry Meaning Header (only for non-DPD dictionaries when multiple entries exist) */}
                  {activeDictTab !== 'dpd' && currentTabResults.length > 1 && (
                    <div className="flex items-center justify-end mb-1 text-xs text-[var(--text-secondary)]">
                      <button
                        type="button"
                        onClick={() => {
                          if (contentContainerRef.current) {
                            contentContainerRef.current.scrollTo({ top: 0, behavior: 'smooth' });
                            setIsMeaningsExpanded(true);
                          }
                        }}
                        className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--accent)] hover:underline cursor-pointer py-0.5 shrink-0"
                        title="Jump back to meanings"
                      >
                        <span className="inline-flex items-center justify-center h-[16px] shrink-0">
                          <span className="text-[10px] px-1.5 py-0.2 rounded-full font-bold text-center leading-none inline-flex items-center justify-center bg-[var(--accent)] text-white">
                            {idx + 1}/{currentTabResults.length}
                          </span>
                        </span>
                        <span>↑ Meanings</span>
                      </button>
                    </div>
                  )}

                  <div
                    className="dp9 leading-relaxed"
                    dangerouslySetInnerHTML={{ __html: processedHtml }}
                  />
                </div>
              );
            })}
          </div>
        )}

        {/* No results for current tab (after loading is complete) */}
        {!isLoading && !isBackgroundLoading && currentTabResults.length === 0 && queryWord && (
          <div className="py-10 text-center space-y-3">
            <div className="w-12 h-12 mx-auto rounded-full bg-[var(--bg-secondary)] flex items-center justify-center text-[var(--text-muted)]">
              <BookOpen size={20} />
            </div>
            <p className="text-xs text-[var(--text-muted)]">
              No entries found in <b>{DICT_TABS.find((t) => t.id === activeDictTab)?.label}</b> for &ldquo;{queryWord}&rdquo;.
            </p>
            {lookupData?.hasResults && (
              <p className="text-xs text-[var(--accent)]">
                Check other tabs above for matching entries in different dictionaries.
              </p>
            )}
          </div>
        )}

        {/* Initial / Empty State with Suggestions */}
        {!isLoading && !queryWord && (
          <div className="py-8 text-center space-y-4 text-xs text-[var(--text-muted)]">
            <div className="w-12 h-12 mx-auto rounded-full bg-[var(--bg-secondary)] flex items-center justify-center text-[var(--accent)]">
              <Sparkles size={22} />
            </div>
            <div className="max-w-sm mx-auto space-y-1">
              <h4 className="font-bold text-[var(--text-primary)] text-sm">Comprehensive Pāḷi Dictionaries</h4>
              <p className="text-[11.5px] text-[var(--text-secondary)] leading-relaxed">
                Type any Pāḷi word, root, or inflected form in the search box above, or double-click any word in the reader to look up definitions instantly.
              </p>
            </div>

            {/* Sample Quick Terms */}
            <div className="pt-2">
              <span className="text-[11px] text-[var(--text-muted)] block mb-2">Try quick lookup:</span>
              <div className="flex flex-wrap items-center justify-center gap-1.5">
		{['buddha', 'dhamma', 'saṅgha', 'nibbāna', 'anatta', 'how are you', 'venerable paññindriya', 'sīla', 'samādhi', 'paññā', 'mettā'].map((w) => (
                  <button
                    key={w}
                    onClick={() => performLookup(w, true)}
                    className="px-2.5 py-1 rounded-lg bg-[var(--bg-secondary)] hover:bg-[var(--accent-light)] hover:text-[var(--accent)] border border-[var(--border-color)] text-xs font-mono transition cursor-pointer"
                  >
                    {w}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </>
  );

  // 1. Center Modal Mode
  if (dockMode === 'modal') {
    return (
      <div
        className="dict-overlay animate-fade-in"
        onClick={handleSafeDismiss}
        onTouchEnd={(e) => {
          if (e.target === e.currentTarget) {
            handleSafeDismiss(e);
          }
        }}
      >
        <div
          ref={modalPanelRef}
          role="dialog"
          aria-modal="true"
          aria-label="Pāḷi Dictionary"
          onPointerDownCapture={markPointerDownInsideDictPanel}
          onClickCapture={markInsideDictPanel}
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
          className="dict-panel-modal flex flex-col bg-[var(--bg-primary)] text-[var(--text-primary)] border-[var(--border-color)]"
          style={{ '--dict-font-size': `${15 * fontSizeMultiplier}px` }}
          onClick={(e) => e.stopPropagation()}
        >
          {renderInnerContent()}
        </div>
      </div>
    );
  }

  // 2. Left or Right Side Panels (Default: floating overlay above text so columns never shrink; optional Pin to dock beside text)
  return (
    <aside
      ref={modalPanelRef}
      aria-label="Pāḷi Dictionary"
      onPointerDownCapture={markPointerDownInsideDictPanel}
      onClickCapture={markInsideDictPanel}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      className={`dict-dock-panel dock-${dockMode === 'left' ? 'left' : 'side'} ${
        isPinned ? 'dict-pinned' : 'dict-floating'
      } ${isHeaderHidden ? 'dict-header-hidden' : ''} flex flex-col bg-[var(--bg-primary)] text-[var(--text-primary)] ${
        isResizing ? 'select-none' : ''
      }`}
      style={{
        width: `${dictWidth}px`,
        '--dict-font-size': `${15 * fontSizeMultiplier}px`,
      }}
      onClick={(e) => e.stopPropagation()}
    >
      {renderInnerContent()}
    </aside>
  );
}
