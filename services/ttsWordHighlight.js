'use client';

const STRIP_SELECTOR =
  '.reader-inissaya-pali, .reader-inissaya-bar, .paranum, .sent-paranum, .linked-def-row, .pb, button, svg';

const WORD_CHAR_RE = /[\p{L}\p{M}\p{N}'’_-]/u;

export function findWordBounds(text, charIndex) {
  const s = String(text || '');
  const len = s.length;
  if (len === 0) return { start: 0, end: 0 };
  let idx = Math.max(0, Math.min(len - 1, Number(charIndex) || 0));
  while (idx < len && /\s/.test(s[idx])) idx++;
  if (idx >= len) return { start: len, end: len };
  let start = idx;
  let end = idx + 1;
  while (start > 0 && WORD_CHAR_RE.test(s[start - 1])) start--;
  while (end < len && WORD_CHAR_RE.test(s[end])) end++;
  return { start, end };
}

function isInsideStrippedNode(node, root) {
  let cur = node?.parentElement;
  while (cur && cur !== root) {
    if (typeof cur.matches === 'function' && cur.matches(STRIP_SELECTOR)) {
      return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

const _blockMapCache = new WeakMap();
const _chunkBaseCache = new WeakMap();

export function buildSpokenTextMap(block) {
  if (!block || typeof document === 'undefined') return null;
  const content = block.querySelector?.('.reader-trans-content') || block;
  const cached = _blockMapCache.get(content);
  const rawContentLen = (content.textContent || '').length;
  if (cached && cached.rawContentLen === rawContentLen) {
    return cached;
  }

  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
  const rawChars = [];
  const rawMap = [];
  let node = walker.nextNode();
  while (node) {
    if (!isInsideStrippedNode(node, content)) {
      const val = node.nodeValue || '';
      for (let i = 0; i < val.length; i++) {
        rawChars.push(val[i]);
        rawMap.push({ node, offset: i });
      }
    }
    node = walker.nextNode();
  }

  // Collapse whitespace and strip leading para number to match cleanSpokenText()
  const normChars = [];
  const normMap = [];
  let inSpace = false;
  for (let i = 0; i < rawChars.length; i++) {
    const ch = rawChars[i];
    if (/\s/.test(ch)) {
      if (!inSpace && normChars.length > 0) {
        normChars.push(' ');
        normMap.push(rawMap[i]);
        inSpace = true;
      }
    } else {
      normChars.push(ch);
      normMap.push(rawMap[i]);
      inSpace = false;
    }
  }
  while (normChars.length > 0 && normChars[normChars.length - 1] === ' ') {
    normChars.pop();
    normMap.pop();
  }

  let text = normChars.join('');
  let startOffset = 0;
  const leadMatch = text.match(/^\s*\d+\s*[.।၊။]\s*/);
  if (leadMatch) {
    startOffset = leadMatch[0].length;
    text = text.slice(startOffset);
  }
  const map = startOffset > 0 ? normMap.slice(startOffset) : normMap;

  const entry = { text, map, rawContentLen };
  _blockMapCache.set(content, entry);
  return entry;
}

export function clearWordHighlight() {
  if (typeof document === 'undefined') return;
  try {
    if (typeof CSS !== 'undefined' && CSS.highlights) {
      CSS.highlights.delete('tts-word');
    }
  } catch {}
  try {
    const marks = document.querySelectorAll('mark.tts-word-active');
    for (const mark of marks) {
      const parent = mark.parentNode;
      if (!parent) continue;
      while (mark.firstChild) {
        parent.insertBefore(mark.firstChild, mark);
      }
      parent.removeChild(mark);
      if (typeof parent.normalize === 'function') parent.normalize();
    }
  } catch {}
}

export function highlightSpokenWord(block, spokenText, start, end) {
  if (!block || typeof document === 'undefined') return false;
  const mapped = buildSpokenTextMap(block);
  if (!mapped || !mapped.text || mapped.map.length === 0) return false;

  const s = Math.max(0, Number(start) || 0);
  const e = Math.max(s, Number(end) || s);
  if (e <= s) return false;

  let chunkBase = 0;
  if (spokenText) {
    let blockCache = _chunkBaseCache.get(block);
    if (blockCache && blockCache.rawContentLen === mapped.rawContentLen && blockCache.spokenText === spokenText) {
      chunkBase = blockCache.chunkBase;
    } else {
      const idx = mapped.text.indexOf(spokenText);
      if (idx >= 0) {
        chunkBase = idx;
      } else {
        const lowIdx = mapped.text.toLowerCase().indexOf(spokenText.toLowerCase());
        if (lowIdx >= 0) chunkBase = lowIdx;
      }
      _chunkBaseCache.set(block, {
        rawContentLen: mapped.rawContentLen,
        spokenText,
        chunkBase,
      });
    }
  }

  const gStart = Math.max(0, Math.min(mapped.map.length - 1, chunkBase + s));
  const gEnd = Math.max(gStart + 1, Math.min(mapped.map.length, chunkBase + e));
  const startPos = mapped.map[gStart];
  const endPos = mapped.map[gEnd - 1];
  if (!startPos || !endPos) return false;

  try {
    const range = document.createRange();
    range.setStart(startPos.node, startPos.offset);
    range.setEnd(endPos.node, endPos.offset + 1);

    if (typeof CSS !== 'undefined' && CSS.highlights && typeof Highlight !== 'undefined') {
      CSS.highlights.delete('tts-word');
      CSS.highlights.set('tts-word', new Highlight(range));
      return true;
    }

    clearWordHighlight();
    if (startPos.node === endPos.node && startPos.node.nodeType === Node.TEXT_NODE) {
      const mark = document.createElement('mark');
      mark.className = 'tts-word-active';
      range.surroundContents(mark);
      return true;
    }
  } catch {}
  return false;
}
