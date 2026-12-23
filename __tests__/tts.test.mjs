import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildTtsQueueFromDom,
  detectViewportStartTarget,
  findNextTtsStepIndex,
  findPrevTtsStepIndex,
  findTtsHighlightBlock,
  hasNativeFlutterTts,
  isTtsSupported,
  orderTtsLangIds,
} from '../services/tts.js';

function makeMockNode({ tag = 'div', attrs = {}, text = '', children = [] } = {}) {
  const node = {
    tag,
    attrs: { ...attrs },
    text,
    children: [...children],
    parentNode: null,
    getAttribute(name) {
      return this.attrs[name] ?? null;
    },
    get textContent() {
      if (this.children.length === 0) return this.text;
      return this.children.map((c) => c.textContent).join('');
    },
    remove() {
      if (!this.parentNode) return;
      this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
      this.parentNode = null;
    },
    cloneNode(deep) {
      const clonedChildren = deep ? this.children.map((c) => c.cloneNode(true)) : [];
      const copy = makeMockNode({ tag: this.tag, attrs: this.attrs, text: this.text, children: clonedChildren });
      for (const c of copy.children) c.parentNode = copy;
      return copy;
    },
    matchesSelector(sel) {
      const parts = sel.split(',').map((s) => s.trim()).filter(Boolean);
      return parts.some((part) => {
        if (part.startsWith('.')) {
          const classMatch = part.match(/^\.([a-zA-Z0-9_-]+)/);
          if (!classMatch) return false;
          const classes = (this.attrs.class || '').split(/\s+/);
          if (!classes.includes(classMatch[1])) return false;
          const attrMatches = [...part.matchAll(/\[([^\]=]+)="([^"]*)"\]/g)];
          return attrMatches.every(([, k, v]) => (this.attrs[k] ?? '') === v);
        }
        return this.tag === part;
      });
    },
    querySelectorAll(sel) {
      const out = [];
      const walk = (cur) => {
        for (const ch of cur.children) {
          if (ch.matchesSelector(sel)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    },
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    },
  };
  for (const c of node.children) c.parentNode = node;
  return node;
}

function withMockDom(root, fn) {
  const prevDoc = globalThis.document;
  globalThis.document = root;
  try {
    return fn();
  } finally {
    globalThis.document = prevDoc;
  }
}

test('buildTtsQueueFromDom reads ALL sentences in Sentence Mode and interleaves languages', () => {
  const pair1 = makeMockNode({
    attrs: { class: 'sent-pair', 'data-line': '1' },
    children: [
      makeMockNode({
        attrs: { class: 'sent-pair-trans reader-trans-block', 'data-trans-lang': 'en', 'data-line': '1' },
        children: [makeMockNode({ attrs: { class: 'reader-trans-content' }, text: 'First sentence.' })],
      }),
      makeMockNode({
        attrs: { class: 'sent-pair-trans reader-trans-block', 'data-trans-lang': 'vi', 'data-line': '1' },
        children: [makeMockNode({ attrs: { class: 'reader-trans-content' }, text: 'Câu thứ nhất.' })],
      }),
    ],
  });
  const pair2 = makeMockNode({
    attrs: { class: 'sent-pair', 'data-line': '2' },
    children: [
      makeMockNode({
        attrs: { class: 'sent-pair-trans reader-trans-block', 'data-trans-lang': 'en', 'data-line': '2' },
        children: [makeMockNode({ attrs: { class: 'reader-trans-content' }, text: 'Second sentence.' })],
      }),
      makeMockNode({
        attrs: { class: 'sent-pair-trans reader-trans-block', 'data-trans-lang': 'vi', 'data-line': '2' },
        children: [makeMockNode({ attrs: { class: 'reader-trans-content' }, text: 'Câu thứ hai.' })],
      }),
    ],
  });
  const row = makeMockNode({
    attrs: { class: 'reader-para-row reader-sent-pairs', 'data-para': '4', 'data-pindex': '4' },
    children: [pair1, pair2],
  });
  const main = makeMockNode({ attrs: { class: 'content-area', 'data-active-pane': 'true' }, children: [row] });
  const doc = makeMockNode({ children: [main] });

  const queue = withMockDom(doc, () => buildTtsQueueFromDom(['english', 'vietnamese'], '4'));
  assert.equal(queue.length, 4);
  assert.deepEqual(
    queue.map((q) => [q.line, q.langCode, q.text]),
    [
      ['1', 'en', 'First sentence.'],
      ['1', 'vi', 'Câu thứ nhất.'],
      ['2', 'en', 'Second sentence.'],
      ['2', 'vi', 'Câu thứ hai.'],
    ]
  );
  assert.equal(queue[0].paraStart, true);
  assert.equal(queue[1].paraStart, false);

  const b2 = withMockDom(doc, () => findTtsHighlightBlock(queue[2], doc));
  assert.equal(b2?.getAttribute('data-line'), '2');
  assert.equal(b2?.getAttribute('data-trans-lang'), 'en');
});

test('buildTtsQueueFromDom strips Inline Nissaya Pali spans', () => {
  const content = makeMockNode({
    attrs: { class: 'reader-trans-content' },
    children: [
      makeMockNode({ attrs: { class: 'reader-inissaya-target' }, text: 'At that time' }),
      makeMockNode({ attrs: { class: 'reader-inissaya-pali' }, text: ' (tena samayena)' }),
      makeMockNode({ text: ', the Blessed One' }),
      makeMockNode({ attrs: { class: 'reader-inissaya-pali' }, text: ' (bhagavā)' }),
      makeMockNode({ text: '.' }),
    ],
  });
  const block = makeMockNode({
    attrs: { class: 'reader-trans-block', 'data-trans-lang': 'en', 'data-line': '1' },
    children: [content],
  });
  const row = makeMockNode({
    attrs: { class: 'reader-para-row', 'data-para': '1', 'data-pindex': '1' },
    children: [block],
  });
  const doc = makeMockNode({ children: [makeMockNode({ attrs: { class: 'content-area' }, children: [row] })] });

  const queue = withMockDom(doc, () => buildTtsQueueFromDom(['english'], '1'));
  assert.equal(queue.length, 1);
  assert.equal(queue[0].text, 'At that time, the Blessed One.');
});

test('hasNativeFlutterTts enables isTtsSupported without window.speechSynthesis', () => {
  const prevWin = globalThis.window;
  globalThis.window = {
    __tipitakaNativeTtsAvailable: true,
    flutter_inappwebview: { callHandler: async () => ({ ok: true }) },
  };
  try {
    assert.equal(hasNativeFlutterTts(), true);
    assert.equal(isTtsSupported(), true);
  } finally {
    globalThis.window = prevWin;
  }
});

test('detectViewportStartTarget picks first visible sentence in window-scroll mode', () => {
  const mkRect = (top, bottom) => ({ top, bottom, height: bottom - top });
  const offscreenPair = makeMockNode({
    attrs: { class: 'sent-pair', 'data-line': '1' },
    children: [makeMockNode({ attrs: { class: 'reader-trans-block', 'data-trans-lang': 'en' }, text: 'Offscreen.' })],
  });
  offscreenPair.getBoundingClientRect = () => mkRect(-900, -700);
  const offscreenRow = makeMockNode({
    attrs: { class: 'reader-para-row', 'data-pindex': '1', 'data-para': '1' },
    children: [offscreenPair],
  });
  offscreenRow.getBoundingClientRect = () => mkRect(-900, -700);

  const s1 = makeMockNode({
    attrs: { class: 'sent-pair', 'data-line': '1' },
    children: [makeMockNode({ attrs: { class: 'reader-trans-block', 'data-trans-lang': 'en' }, text: 'Scrolled past.' })],
  });
  s1.getBoundingClientRect = () => mkRect(-120, 20);
  const s2 = makeMockNode({
    attrs: { class: 'sent-pair', 'data-line': '2' },
    children: [makeMockNode({ attrs: { class: 'reader-trans-block', 'data-trans-lang': 'en' }, text: 'First visible.' })],
  });
  s2.getBoundingClientRect = () => mkRect(60, 140);

  const visibleRow = makeMockNode({
    attrs: { class: 'reader-para-row', 'data-pindex': '5' },
    children: [s1, s2],
  });
  visibleRow.getBoundingClientRect = () => mkRect(-120, 300);

  const chapBlock = makeMockNode({
    attrs: { class: 'chapter-content-block', 'data-chapter': '2' },
    children: [offscreenRow, visibleRow],
  });
  visibleRow.closest = () => chapBlock;
  offscreenRow.closest = () => chapBlock;

  const main = makeMockNode({ attrs: { class: 'content-area', 'data-active-pane': 'true' }, children: [chapBlock] });
  main.getBoundingClientRect = () => mkRect(-1500, 1200);
  const doc = makeMockNode({ children: [main] });

  const prevWin = globalThis.window;
  globalThis.window = { innerHeight: 800 };
  try {
    const target = withMockDom(doc, () => detectViewportStartTarget(['english']));
    assert.deepEqual(target, { para: null, pindex: '5', line: '2', chapterIdx: 2 });

    const queue = withMockDom(doc, () => buildTtsQueueFromDom(['english'], target));
    assert.equal(queue.length, 1);
    assert.equal(queue[0].text, 'First visible.');
    assert.equal(queue[0].chapterIdx, 2);
  } finally {
    globalThis.window = prevWin;
  }
});

test('findNextTtsStepIndex and findPrevTtsStepIndex step by sentence in Sentence Mode', () => {
  const items = [
    { chapterIdx: 0, pindex: '4', para: '4', line: '1', langCode: 'en' },
    { chapterIdx: 0, pindex: '4', para: '4', line: '1', langCode: 'vi' },
    { chapterIdx: 0, pindex: '4', para: '4', line: '2', langCode: 'en' },
    { chapterIdx: 0, pindex: '4', para: '4', line: '2', langCode: 'vi' },
    { chapterIdx: 0, pindex: '5', para: '5', line: '1', langCode: 'en' },
  ];
  assert.equal(findNextTtsStepIndex(items, 0), 2);
  assert.equal(findNextTtsStepIndex(items, 2), 4);
  assert.equal(findNextTtsStepIndex(items, 4), -1);
  assert.equal(findPrevTtsStepIndex(items, 4), 2);
  assert.equal(findPrevTtsStepIndex(items, 3), 0);
});

test('orderTtsLangIds projects stale saved order onto current display order', () => {
  assert.deepEqual(
    orderTtsLangIds(['english', 'german'], ['german', 'english']),
    ['german', 'english']
  );
  assert.deepEqual(
    orderTtsLangIds(['english', 'vietnamese'], ['german', 'english', 'vietnamese']),
    ['english', 'vietnamese']
  );
});
