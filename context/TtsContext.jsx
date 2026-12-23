'use client';

import React, { createContext, useContext, useState, useRef, useCallback, useEffect } from 'react';
import { useTabs } from './TabContext';
import { useThemeSettings } from './ThemeSettingsContext';
import {
  hasNativeFlutterTts,
  callNativeTts,
  isTtsSupported,
  isAndroidChrome,
  ensureTtsVoices,
  getEnabledTtsLangIds,
  orderTtsLangIds,
  detectViewportStartTarget,
  buildTtsQueueFromDom,
  findNextTtsStepIndex,
  findPrevTtsStepIndex,
  findTtsHighlightBlock,
  getTtsVoices,
  pickVoiceForLang,
  TTS_LANG_ID_TO_CODE,
  TTS_LANG_ID_TO_BCP47,
  TTS_LANG_LABEL,
} from '../services/tts';
import {
  findWordBounds,
  highlightSpokenWord,
  clearWordHighlight,
} from '../services/ttsWordHighlight';

const TtsContext = createContext(null);

const LS_KEYS = {
  LANGS: 'tipitaka_tts_langs_v2',
  LANGS_FOR: 'tipitaka_tts_langs_for_v2',
  VOICES: 'tipitaka_tts_voices_v2',
  RATE: 'tipitaka_tts_rate_v2',
  PITCH: 'tipitaka_tts_pitch_v2',
  VOLUME: 'tipitaka_tts_volume_v2',
  FOLLOW: 'tipitaka_tts_follow_v2',
};

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function TtsProvider({ children }) {
  const { activeTab, activeBookCode, openBook, loadChapter } = useTabs();
  const { settings, openLanguageMenu } = useThemeSettings();

  const [isActive, setIsActive] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [current, setCurrent] = useState(null); // { para, langId, langLabel, index, total }
  const [ttsLangs, setTtsLangs] = useState([]);
  const [showLangPrompt, setShowLangPrompt] = useState(false);
  const [showPlayer, setShowPlayer] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [noTransNotice, setNoTransNotice] = useState(false);
  const [ttsError, setTtsError] = useState('');
  const [voices, setVoices] = useState([]);
  const [ttsVoices, setTtsVoices] = useState({});
  const [rate, setRateState] = useState(1);
  const [pitch, setPitchState] = useState(1);
  const [volume, setVolumeState] = useState(1);
  const [follow, setFollowState] = useState(true);
  const [isAdvancing, setIsAdvancing] = useState(false);
  const [isSupported, setIsSupported] = useState(false);

  const itemsRef = useRef([]);
  const indexRef = useRef(0);
  const stateRef = useRef({ active: false, playing: false, paused: false });
  const prefsRef = useRef({ voices: {}, rate: 1, pitch: 1, volume: 1, follow: true, langs: [] });
  const tokenRef = useRef(0);
  const activeTabRef = useRef(null);
  const startingRef = useRef(false);
  const utterRef = useRef(null);
  const stuckTimerRef = useRef(null);
  const nativeBookCodeRef = useRef(null);
  const lastNativeSyncChapRef = useRef('');
  const highlightPollRef = useRef(null);
  const activeBlockRef = useRef(null);
  const activeSpokenTextRef = useRef('');

  activeTabRef.current = activeTab;

  const enabledLangIds = getEnabledTtsLangIds(settings);
  const enabledKey = enabledLangIds.slice().sort().join(',');
  const enabledOrderKey = enabledLangIds.join(',');

  const syncState = useCallback((patch) => {
    Object.assign(stateRef.current, patch);
    if (patch.active !== undefined) setIsActive(patch.active);
    if (patch.playing !== undefined) setIsPlaying(patch.playing);
    if (patch.paused !== undefined) setIsPaused(patch.paused);
  }, []);

  // Load persisted prefs once.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    setIsSupported(isTtsSupported());
    try {
      const v = readJson(LS_KEYS.VOICES, {});
      const r = parseFloat(localStorage.getItem(LS_KEYS.RATE) ?? '1');
      const p = parseFloat(localStorage.getItem(LS_KEYS.PITCH) ?? '1');
      const vol = parseFloat(localStorage.getItem(LS_KEYS.VOLUME) ?? '1');
      const f = localStorage.getItem(LS_KEYS.FOLLOW);
      const saved = readJson(LS_KEYS.LANGS, []);
      prefsRef.current = {
        voices: v && typeof v === 'object' ? v : {},
        rate: !isNaN(r) && r >= 0.5 && r <= 2 ? r : 1,
        pitch: !isNaN(p) && p >= 0 && p <= 2 ? p : 1,
        volume: !isNaN(vol) && vol >= 0 && vol <= 1 ? vol : 1,
        follow: f === null ? true : f === 'true',
        langs: Array.isArray(saved) ? saved : [],
      };
      setTtsVoices(prefsRef.current.voices);
      setRateState(prefsRef.current.rate);
      setPitchState(prefsRef.current.pitch);
      setVolumeState(prefsRef.current.volume);
      setFollowState(prefsRef.current.follow);
      setTtsLangs(prefsRef.current.langs);
    } catch {}
  }, []);

  // Track async voice loading (empty on first call in Safari/iOS) or fetch native OS voices.
  useEffect(() => {
    if (!isTtsSupported()) return;
    if (hasNativeFlutterTts()) {
      callNativeTts('ttsGetVoices')
        .then((res) => {
          const list = Array.isArray(res?.voices) ? res.voices : Array.isArray(res) ? res : [];
          setVoices(list);
        })
        .catch(() => {});
      return;
    }
    const update = () => setVoices(getTtsVoices());
    update();
    try {
      window.speechSynthesis.onvoiceschanged = update;
    } catch {}
    return () => {
      try {
        if (window.speechSynthesis) window.speechSynthesis.onvoiceschanged = null;
      } catch {}
    };
  }, []);

  const clearHighlight = useCallback(() => {
    activeBlockRef.current = null;
    activeSpokenTextRef.current = '';
    clearWordHighlight();
    if (typeof document === 'undefined') return;
    document.querySelectorAll('.tts-speaking').forEach((el) => el.classList.remove('tts-speaking'));
  }, []);

  const highlightItem = useCallback(
    (item) => {
      clearHighlight();
      if (!item || typeof document === 'undefined') return false;
      const block = findTtsHighlightBlock(item, document);
      if (block) {
        activeBlockRef.current = block;
        activeSpokenTextRef.current = item.text || '';
        block.classList.add('tts-speaking');
        if (prefsRef.current.follow) {
          try {
            block.scrollIntoView({ behavior: 'smooth', block: 'center' });
          } catch {
            try {
              block.scrollIntoView();
            } catch {}
          }
        }
        return true;
      }
      return false;
    },
    [clearHighlight]
  );

  const resolveVoice = useCallback(
    (langId) => {
      const savedUri = prefsRef.current.voices?.[langId];
      const list = getTtsVoices();
      if (savedUri) {
        const found = list.find((v) => v.voiceURI === savedUri);
        if (found) return found;
      }
      return pickVoiceForLang(list, langId);
    },
    []
  );

  // Index of the item last retried with a default voice (silent-voice watchdog).
  const retryRef = useRef({ idx: -1 });

  const speakAt = useCallback(
    (idx) => {
      if (!isTtsSupported() || hasNativeFlutterTts()) return;
      const items = itemsRef.current;
      if (idx < 0 || idx >= items.length) return;
      const item = items[idx];
      indexRef.current = idx;
      const token = ++tokenRef.current;
      if (stuckTimerRef.current) {
        clearTimeout(stuckTimerRef.current);
        stuckTimerRef.current = null;
      }
      utterRef.current = null;
      // Cancel-then-speak back-to-back drops utterances on Chrome Android,
      // so always cancel first and speak after a short delay.
      try {
        window.speechSynthesis.cancel();
      } catch {}
      setCurrent({
        para: item.para,
        pindex: item.pindex,
        line: item.line ?? null,
        langId: item.langId,
        langCode: item.langCode,
        langLabel: TTS_LANG_LABEL[item.langId] || item.langId,
        index: idx,
        total: items.length,
      });
      highlightItem(item);
      const delay = isAndroidChrome() ? 250 : 60;
      setTimeout(() => {
        if (token !== tokenRef.current) return;
        if (!stateRef.current.playing || stateRef.current.paused) return;
        const bcp47 = TTS_LANG_ID_TO_BCP47[item.langId] || 'en-US';
        const useDefault = retryRef.current.idx === idx;
        const utter = new SpeechSynthesisUtterance(item.text);
        utterRef.current = utter;
        const voice = useDefault ? null : resolveVoice(item.langId);
        if (voice) {
          utter.voice = voice;
          utter.lang = voice.lang || bcp47;
        } else {
          // No matching voice on this device (e.g. Myanmar voice not
          // installed): let the engine fall back instead of forcing a locale
          // it cannot serve, which ends instantly and silently.
          utter.lang = useDefault ? bcp47.split('-')[0] : bcp47;
        }
        utter.rate = prefsRef.current.rate;
        utter.pitch = prefsRef.current.pitch;
        utter.volume = prefsRef.current.volume;

        let didStart = false;
        const speakStartedAt = Date.now();
        utter.onstart = () => {
          didStart = true;
        };
        utter.onboundary = (e) => {
          if (token !== tokenRef.current) return;
          if (!stateRef.current.playing || stateRef.current.paused) return;
          if (typeof e?.charIndex !== 'number') return;
          const start = e.charIndex;
          const end =
            typeof e.charLength === 'number' && e.charLength > 0
              ? start + e.charLength
              : findWordBounds(item.text, start).end;
          highlightSpokenWord(activeBlockRef.current, item.text, start, end);
        };

        const clearStuck = () => {
          if (stuckTimerRef.current) {
            clearTimeout(stuckTimerRef.current);
            stuckTimerRef.current = null;
          }
        };

        const handleEnd = () => {
          clearStuck();
          if (utterRef.current === utter) utterRef.current = null;
          if (token !== tokenRef.current) return;
          if (!stateRef.current.playing || stateRef.current.paused) return;
          const elapsed = Date.now() - speakStartedAt;
          // Silent-voice watchdog: a real utterance cannot finish in <400ms without starting.
          if (!didStart && elapsed < 400 && item.text.length > 15 && !useDefault) {
            retryRef.current = { idx };
            speakAt(idx);
            return;
          }
          advanceRef.current(1);
        };
        utter.onend = handleEnd;
        utter.onerror = (e) => {
          clearStuck();
          if (utterRef.current === utter) utterRef.current = null;
          if (token !== tokenRef.current) return;
          if (e?.error === 'canceled' || e?.error === 'interrupted') return;
          handleEnd();
        };

        const maxWaitMs = Math.max(25000, Math.round((item.text.length * 180) / Math.max(0.5, prefsRef.current.rate)));
        stuckTimerRef.current = setTimeout(() => {
          if (token !== tokenRef.current) return;
          if (!stateRef.current.playing || stateRef.current.paused) return;
          handleEnd();
        }, maxWaitMs);

        try {
          window.speechSynthesis.speak(utter);
        } catch {
          clearStuck();
        }
      }, delay);
    },
    [highlightItem, resolveVoice]
  );

  const stopInternal = useCallback(
    (keepPlayer = false) => {
      tokenRef.current++;
      if (stuckTimerRef.current) {
        clearTimeout(stuckTimerRef.current);
        stuckTimerRef.current = null;
      }
      if (highlightPollRef.current) {
        clearInterval(highlightPollRef.current);
        highlightPollRef.current = null;
      }
      utterRef.current = null;
      nativeBookCodeRef.current = null;
      lastNativeSyncChapRef.current = '';
      if (hasNativeFlutterTts()) {
        callNativeTts('ttsStop').catch(() => {});
      } else {
        try {
          if (isTtsSupported()) window.speechSynthesis.cancel();
        } catch {}
      }
      itemsRef.current = [];
      indexRef.current = 0;
      clearHighlight();
      syncState({ active: false, playing: false, paused: false });
      setCurrent(null);
      setIsAdvancing(false);
      setTtsError('');
      if (!keepPlayer) {
        setShowPlayer(false);
        setShowSettings(false);
      }
    },
    [clearHighlight, syncState]
  );

  const advanceRef = useRef((dir) => {});
  advanceRef.current = (dir) => {
    const items = itemsRef.current;
    if (items.length === 0) return;
    if (dir > 0) {
      if (indexRef.current + 1 < items.length) {
        speakAt(indexRef.current + 1);
      } else {
        advanceToNextChapter();
      }
    } else {
      // Previous sentence (in sentence mode) or previous paragraph (in paragraph mode).
      const idx = findPrevTtsStepIndex(items, indexRef.current);
      if (stateRef.current.paused) {
        indexRef.current = idx;
        const item = items[idx];
        setCurrent({
          para: item.para,
          pindex: item.pindex,
          line: item.line ?? null,
          langId: item.langId,
          langCode: item.langCode,
          langLabel: TTS_LANG_LABEL[item.langId] || item.langId,
          index: idx,
          total: items.length,
        });
        highlightItem(item);
      } else {
        speakAt(idx);
      }
    }
  };

  const jumpPara = useCallback(
    (dir) => {
      if (hasNativeFlutterTts()) {
        if (!stateRef.current.active) return;
        callNativeTts(dir > 0 ? 'ttsNextPara' : 'ttsPrevPara').catch(() => {});
        return;
      }
      if (!stateRef.current.active || itemsRef.current.length === 0) return;
      if (dir > 0) {
        // Next sentence (in sentence mode) or next paragraph (in paragraph mode).
        const items = itemsRef.current;
        const idx = findNextTtsStepIndex(items, indexRef.current);
        if (idx < 0) {
          advanceToNextChapter();
          return;
        }
        if (stateRef.current.paused) {
          indexRef.current = idx;
          const item = items[idx];
          setCurrent({
            para: item.para,
            pindex: item.pindex,
            line: item.line ?? null,
            langId: item.langId,
            langCode: item.langCode,
            langLabel: TTS_LANG_LABEL[item.langId] || item.langId,
            index: idx,
            total: items.length,
          });
          highlightItem(item);
        } else {
          speakAt(idx);
        }
      } else {
        advanceRef.current(-1);
      }
    },
    [highlightItem, speakAt]
  );

  const advanceToNextChapter = useCallback(() => {
    const tab = activeTabRef.current;
    const bookCode = tab?.bookCode;
    const curIdx = tab?.currentChapterIdx;
    const total = tab?.chapters?.length ?? tab?.chapter_count ?? 0;
    if (!bookCode || curIdx === undefined || curIdx === null || !total || curIdx + 1 >= total) {
      stopInternal(true);
      return;
    }
    const nextIdx = curIdx + 1;
    setIsAdvancing(true);
    try {
      if (typeof loadChapter === 'function') loadChapter(bookCode, nextIdx);
    } catch {}
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      setIsAdvancing(false);
      if (!ok || !stateRef.current.active) {
        if (stateRef.current.active) stopInternal(true);
        return;
      }
      const items = buildTtsQueueFromDom(prefsRef.current.langs, null);
      if (items.length === 0) {
        stopInternal(true);
        return;
      }
      itemsRef.current = items;
      speakAt(0);
    };
    try {
      openBook(bookCode, { targetChapterIdx: nextIdx }).then?.(() => {}).catch?.(() => {});
    } catch {}
    // Poll for the next chapter's rendered translation rows (lazy translations).
    let attempts = 0;
    const timer = setInterval(() => {
      attempts++;
      if (!stateRef.current.active) {
        clearInterval(timer);
        setIsAdvancing(false);
        return;
      }
      const items = buildTtsQueueFromDom(prefsRef.current.langs, null);
      if (items.length > 0 || attempts >= 20) {
        clearInterval(timer);
        finish(items.length > 0);
      }
    }, 500);
  }, [loadChapter, openBook, speakAt, stopInternal]);

  const beginQueue = useCallback(
    (langIds, target) => {
      if (!isTtsSupported()) return;
      const startPara = typeof target === 'object' && target !== null ? target.para : target;
      const startPindex = typeof target === 'object' && target !== null ? target.pindex : null;
      const startLine = typeof target === 'object' && target !== null ? target.line : null;

      if (hasNativeFlutterTts()) {
        const tab = activeTabRef.current;
        const bookCode = tab?.bookCode;
        const chapterIdx =
          typeof target?.chapterIdx === 'number' ? target.chapterIdx : (tab?.currentChapterIdx ?? 0);
        if (!bookCode) {
          stopInternal(true);
          return;
        }
        prefsRef.current.langs = langIds;
        setTtsLangs(langIds);
        try {
          localStorage.setItem(LS_KEYS.LANGS, JSON.stringify(langIds));
          localStorage.setItem(LS_KEYS.LANGS_FOR, enabledKey);
        } catch {}
        nativeBookCodeRef.current = bookCode;
        lastNativeSyncChapRef.current = `${bookCode}:${chapterIdx}`;
        syncState({ active: true, playing: true, paused: false });
        setShowPlayer(true);
        setShowSettings(false);
        setNoTransNotice(false);
        setTtsError('');
        setCurrent(null);
        callNativeTts('ttsStart', {
          bookCode,
          bookTitle: tab?.title || bookCode,
          chapterIdx,
          startPara,
          startPindex,
          startLine,
          langIds,
          langCodes: langIds.map((id) => TTS_LANG_ID_TO_CODE[id]).filter(Boolean),
          granularity: settings?.translationGranularity || 'sentence',
          voices: prefsRef.current.voices,
          rate: prefsRef.current.rate,
          pitch: prefsRef.current.pitch,
          volume: prefsRef.current.volume,
          follow: prefsRef.current.follow,
        }).catch(() => {});
        return;
      }

      // Reserve this start so a concurrent stop() aborts the voice wait below.
      const myToken = ++tokenRef.current;
      retryRef.current = { idx: -1 };
      syncState({ active: true, playing: true, paused: false });
      setShowPlayer(true);
      setShowSettings(false);
      setNoTransNotice(false);
      setCurrent(null);
      // Wait for real voices first: starting with an empty voice list makes
      // Chrome Android end every utterance instantly (rapid silent skipping).
      ensureTtsVoices(2500).then(() => {
        if (myToken !== tokenRef.current) return;
        if (!stateRef.current.active) return;
        const items = buildTtsQueueFromDom(langIds, target);
        if (items.length === 0) {
          stopInternal(true);
          return;
        }
        prefsRef.current.langs = langIds;
        setTtsLangs(langIds);
        try {
          localStorage.setItem(LS_KEYS.LANGS, JSON.stringify(langIds));
          localStorage.setItem(LS_KEYS.LANGS_FOR, enabledKey);
        } catch {}
        itemsRef.current = items;
        speakAt(0);
      });
    },
    [enabledKey, settings?.translationGranularity, speakAt, stopInternal, syncState]
  );

  const startWithLangs = useCallback(
    (langIds) => {
      if (!isTtsSupported()) return;
      const ids = orderTtsLangIds(langIds, getEnabledTtsLangIds(settings));
      if (ids.length === 0) return;
      setShowLangPrompt(false);
      const target = detectViewportStartTarget(ids);
      beginQueue(ids, target);
    },
    [beginQueue, settings]
  );

  const startReadAloud = useCallback(() => {
    if (!isTtsSupported() || startingRef.current) return;
    if (stateRef.current.active) {
      // Already reading: toggle player visibility.
      setShowPlayer((v) => !v);
      return;
    }
    const enabled = getEnabledTtsLangIds(settings);
    if (enabled.length === 0) {
      setNoTransNotice(true);
      setShowPlayer(true);
      return;
    }
    startingRef.current = true;
    setTimeout(() => {
      startingRef.current = false;
    }, 500);
    if (enabled.length === 1) {
      startWithLangs(enabled);
      return;
    }
    const savedFor = (() => {
      try {
        return localStorage.getItem(LS_KEYS.LANGS_FOR) || '';
      } catch {
        return '';
      }
    })();
    const saved = prefsRef.current.langs || [];
    const valid =
      savedFor === enabledKey &&
      saved.length > 0 &&
      saved.every((id) => enabled.includes(id));
    if (valid) {
      startWithLangs(orderTtsLangIds(saved, enabled));
    } else {
      setShowLangPrompt(true);
      setShowPlayer(false);
    }
  }, [enabledKey, settings, startWithLangs]);

  const togglePlayPause = useCallback(() => {
    if (hasNativeFlutterTts()) {
      if (!stateRef.current.active) return;
      callNativeTts('ttsTogglePlayPause').catch(() => {});
      return;
    }
    if (!stateRef.current.active || itemsRef.current.length === 0) return;
    if (stateRef.current.paused) {
      syncState({ playing: true, paused: false });
      speakAt(indexRef.current);
    } else {
      // Pause = cancel + hold position (avoids iOS resume quirks).
      tokenRef.current++;
      try {
        window.speechSynthesis.cancel();
      } catch {}
      syncState({ playing: true, paused: true });
    }
  }, [speakAt, syncState]);

  const stop = useCallback(() => {
    stopInternal(false);
  }, [stopInternal]);

  // Stop on book/tab switch (chapter advance keeps the same book code).
  const prevBookRef = useRef(activeBookCode);
  useEffect(() => {
    if (prevBookRef.current !== activeBookCode) {
      prevBookRef.current = activeBookCode;
      if (stateRef.current.active) {
        if (hasNativeFlutterTts() && nativeBookCodeRef.current === activeBookCode) {
          return;
        }
        stopInternal(false);
      }
    }
  }, [activeBookCode, stopInternal]);

  // Subscribe to native Flutter TTS state updates & chapter sync events.
  useEffect(() => {
    if (typeof window === 'undefined' || !hasNativeFlutterTts()) return;

    const handleNativeEvent = (ev) => {
      if (!ev || typeof ev !== 'object') return;
      const active = Boolean(ev.active);
      const playing = Boolean(ev.playing);
      const paused = Boolean(ev.paused);
      const advancing = Boolean(ev.advancing);

      syncState({ active, playing, paused });
      setIsAdvancing(advancing);
      if (Array.isArray(ev.langIds) && ev.langIds.length > 0) {
        prefsRef.current.langs = ev.langIds;
        setTtsLangs(ev.langIds);
      }
      if (!active) {
        nativeBookCodeRef.current = null;
        lastNativeSyncChapRef.current = '';
        if (highlightPollRef.current) {
          clearInterval(highlightPollRef.current);
          highlightPollRef.current = null;
        }
        clearHighlight();
        setCurrent(null);
        if (ev.error) {
          setTtsError(String(ev.error));
          setShowPlayer(true);
        }
        return;
      }

      if (ev.error) {
        setTtsError(String(ev.error));
      } else {
        setTtsError('');
      }

      if (ev.bookCode) {
        nativeBookCodeRef.current = ev.bookCode;
      }
      setShowPlayer(true);

      const cur = ev.current && typeof ev.current === 'object' ? ev.current : null;
      if (cur) {
        setCurrent({
          para: cur.para,
          pindex: cur.pindex,
          line: cur.line ?? null,
          langId: cur.langId,
          langCode: cur.langCode,
          langLabel: TTS_LANG_LABEL[cur.langId] || cur.langId,
          index: cur.index ?? 0,
          total: cur.total ?? 0,
        });

        const targetBook = ev.bookCode;
        const targetChap = ev.chapterIdx;
        const tab = activeTabRef.current;
        const chapKey = `${targetBook}:${targetChap}`;

        if (
          targetBook &&
          typeof targetChap === 'number' &&
          (tab?.bookCode !== targetBook || tab?.currentChapterIdx !== targetChap)
        ) {
          if (lastNativeSyncChapRef.current !== chapKey) {
            lastNativeSyncChapRef.current = chapKey;
            try {
              if (tab?.bookCode === targetBook && typeof loadChapter === 'function') {
                loadChapter(targetBook, targetChap);
              } else if (typeof openBook === 'function') {
                openBook(targetBook, { targetChapterIdx: targetChap }).then?.(() => {}).catch?.(() => {});
              }
            } catch {}
          }
          if (highlightPollRef.current) clearInterval(highlightPollRef.current);
          let attempts = 0;
          highlightPollRef.current = setInterval(() => {
            attempts++;
            if (highlightItem(cur) || attempts >= 16) {
              clearInterval(highlightPollRef.current);
              highlightPollRef.current = null;
            }
          }, 250);
        } else {
          lastNativeSyncChapRef.current = chapKey;
          highlightItem(cur);
        }
      }
    };

    window.__tipitakaNativeTtsEvent = handleNativeEvent;
    const handleNativeWord = (startOrEv, endArg) => {
      if (!stateRef.current.playing || stateRef.current.paused) return;
      if (typeof startOrEv === 'number' && typeof endArg === 'number') {
        const block = activeBlockRef.current;
        if (block) {
          highlightSpokenWord(block, activeSpokenTextRef.current || '', startOrEv, endArg);
        }
        return;
      }
      if (!startOrEv || typeof startOrEv !== 'object') return;
      const block = activeBlockRef.current || findTtsHighlightBlock(startOrEv, document);
      if (block) {
        highlightSpokenWord(block, startOrEv.text || activeSpokenTextRef.current || '', startOrEv.start, startOrEv.end);
      }
    };
    window.__tipitakaNativeTtsWord = handleNativeWord;
    callNativeTts('ttsGetState')
      .then((st) => {
        if (st && st.active) handleNativeEvent(st);
      })
      .catch(() => {});

    return () => {
      if (highlightPollRef.current) {
        clearInterval(highlightPollRef.current);
        highlightPollRef.current = null;
      }
      if (window.__tipitakaNativeTtsEvent === handleNativeEvent) {
        delete window.__tipitakaNativeTtsEvent;
      }
      if (window.__tipitakaNativeTtsWord === handleNativeWord) {
        delete window.__tipitakaNativeTtsWord;
      }
    };
  }, [clearHighlight, highlightItem, loadChapter, openBook, syncState]);

  // Stop when the enabled translation set changes mid-speech (re-prompt next time).
  const prevEnabledKeyRef = useRef(enabledKey);
  useEffect(() => {
    if (prevEnabledKeyRef.current !== enabledKey) {
      prevEnabledKeyRef.current = enabledKey;
      if (stateRef.current.active) stopInternal(false);
    }
  }, [enabledKey, stopInternal]);

  // Reorder active/saved TTS languages when the user reorders enabled translations.
  const prevEnabledOrderKeyRef = useRef(enabledOrderKey);
  useEffect(() => {
    if (prevEnabledOrderKeyRef.current === enabledOrderKey) return;
    prevEnabledOrderKeyRef.current = enabledOrderKey;
    const saved = prefsRef.current.langs || [];
    if (saved.length === 0) return;
    const reordered = orderTtsLangIds(saved, enabledLangIds);
    if (reordered.join(',') === saved.join(',')) return;
    prefsRef.current.langs = reordered;
    setTtsLangs(reordered);
    try {
      localStorage.setItem(LS_KEYS.LANGS, JSON.stringify(reordered));
    } catch {}
    if (stateRef.current.active && hasNativeFlutterTts()) {
      callNativeTts('ttsUpdateSettings', {
        langIds: reordered,
        voices: prefsRef.current.voices,
        rate: prefsRef.current.rate,
        pitch: prefsRef.current.pitch,
        volume: prefsRef.current.volume,
        follow: prefsRef.current.follow,
      }).catch(() => {});
    }
  }, [enabledOrderKey, enabledLangIds]);

  // Chrome (desktop + Android) auto-pauses long speech chains and never
  // resumes on its own. Nudge it while we are actively playing in web mode.
  useEffect(() => {
    if (!isPlaying || isPaused || hasNativeFlutterTts()) return;
    const t = setInterval(() => {
      try {
        const s = window.speechSynthesis;
        if (s && s.speaking) s.resume();
      } catch {}
    }, 4000);
    return () => clearInterval(t);
  }, [isPlaying, isPaused]);

  // Stop on unmount.
  useEffect(() => {
    return () => {
      try {
        if (isTtsSupported()) window.speechSynthesis.cancel();
      } catch {}
    };
  }, []);

  // Re-speak the current chunk so voice/rate/pitch/volume changes apply immediately.
  const reSpeakCurrent = useCallback(() => {
    if (hasNativeFlutterTts()) {
      if (stateRef.current.active) {
        callNativeTts('ttsUpdateSettings', {
          langIds: prefsRef.current.langs,
          voices: prefsRef.current.voices,
          rate: prefsRef.current.rate,
          pitch: prefsRef.current.pitch,
          volume: prefsRef.current.volume,
          follow: prefsRef.current.follow,
        }).catch(() => {});
      }
      return;
    }
    if (!stateRef.current.active || !stateRef.current.playing || stateRef.current.paused) return;
    if (itemsRef.current.length === 0) return;
    speakAt(indexRef.current);
  }, [speakAt]);

  // Enable/disable a language for the TTS queue (Task 1). Rebuilds the queue
  // from the current paragraph when already reading.
  const toggleTtsLang = useCallback(
    (langId) => {
      const enabled = getEnabledTtsLangIds(settings);
      if (!enabled.includes(langId)) return;
      const current = prefsRef.current.langs.filter((id) => enabled.includes(id));
      const base = current.length > 0 ? current : enabled.slice(0, 1);
      let next;
      if (base.includes(langId)) {
        if (base.length <= 1) return; // Keep at least one language.
        next = base.filter((id) => id !== langId);
      } else {
        const set = new Set([...base, langId]);
        next = enabled.filter((id) => set.has(id));
      }
      prefsRef.current.langs = next;
      setTtsLangs(next);
      try {
        localStorage.setItem(LS_KEYS.LANGS, JSON.stringify(next));
        localStorage.setItem(LS_KEYS.LANGS_FOR, enabled.slice().sort().join(','));
      } catch {}
      if (stateRef.current.active && hasNativeFlutterTts()) {
        callNativeTts('ttsUpdateSettings', {
          langIds: next,
          voices: prefsRef.current.voices,
          rate: prefsRef.current.rate,
          pitch: prefsRef.current.pitch,
          volume: prefsRef.current.volume,
          follow: prefsRef.current.follow,
        }).catch(() => {});
        return;
      }
      if (stateRef.current.active && itemsRef.current.length > 0) {
        const para = itemsRef.current[indexRef.current]?.para || null;
        const items = buildTtsQueueFromDom(next, para);
        if (items.length === 0) {
          stopInternal(true);
          return;
        }
        itemsRef.current = items;
        if (stateRef.current.paused) {
          indexRef.current = 0;
          const item = items[0];
          setCurrent({
            para: item.para,
            langId: item.langId,
            langLabel: TTS_LANG_LABEL[item.langId] || item.langId,
            index: 0,
            total: items.length,
          });
          highlightItem(item);
        } else {
          speakAt(0);
        }
      }
    },
    [highlightItem, settings, speakAt, stopInternal]
  );

  const setVoiceForLang = useCallback((langId, voiceURI) => {
    setTtsVoices((prev) => {
      const next = { ...prev, [langId]: voiceURI };
      prefsRef.current.voices = next;
      try {
        localStorage.setItem(LS_KEYS.VOICES, JSON.stringify(next));
      } catch {}
      return next;
    });
    reSpeakCurrent();
  }, [reSpeakCurrent]);

  // Reset all per-language voices to Auto (best match).
  const resetVoices = useCallback(() => {
    prefsRef.current.voices = {};
    setTtsVoices({});
    try {
      localStorage.setItem(LS_KEYS.VOICES, JSON.stringify({}));
    } catch {}
    reSpeakCurrent();
  }, [reSpeakCurrent]);

  const setRate = useCallback((v) => {
    const n = Math.min(2, Math.max(0.5, Number(v) || 1));
    prefsRef.current.rate = n;
    setRateState(n);
    try {
      localStorage.setItem(LS_KEYS.RATE, String(n));
    } catch {}
    reSpeakCurrent();
  }, [reSpeakCurrent]);

  const setPitch = useCallback((v) => {
    const n = Math.min(2, Math.max(0, Number(v) || 1));
    prefsRef.current.pitch = n;
    setPitchState(n);
    try {
      localStorage.setItem(LS_KEYS.PITCH, String(n));
    } catch {}
    reSpeakCurrent();
  }, [reSpeakCurrent]);

  const setVolume = useCallback((v) => {
    const n = Math.min(1, Math.max(0, Number(v)));
    prefsRef.current.volume = isNaN(n) ? 1 : n;
    setVolumeState(prefsRef.current.volume);
    try {
      localStorage.setItem(LS_KEYS.VOLUME, String(prefsRef.current.volume));
    } catch {}
    reSpeakCurrent();
  }, [reSpeakCurrent]);

  const setFollow = useCallback((v) => {
    prefsRef.current.follow = !!v;
    setFollowState(!!v);
    try {
      localStorage.setItem(LS_KEYS.FOLLOW, String(!!v));
    } catch {}
  }, []);

  const value = {
    isSupported,
    isActive,
    isPlaying,
    isPaused,
    isAdvancing,
    current,
    ttsLangs,
    enabledLangIds,
    showLangPrompt,
    setShowLangPrompt,
    showPlayer,
    setShowPlayer,
    showSettings,
    setShowSettings,
    noTransNotice,
    setNoTransNotice,
    ttsError,
    setTtsError,
    voices,
    ttsVoices,
    rate,
    pitch,
    volume,
    follow,
    openLanguageMenu,
    startReadAloud,
    startWithLangs,
    togglePlayPause,
    stop,
    nextPara: () => jumpPara(1),
    prevPara: () => jumpPara(-1),
    toggleTtsLang,
    setVoiceForLang,
    resetVoices,
    setRate,
    setPitch,
    setVolume,
    setFollow,
  };

  return <TtsContext.Provider value={value}>{children}</TtsContext.Provider>;
}

export function useTts() {
  const ctx = useContext(TtsContext);
  if (!ctx) throw new Error('useTts must be used within a TtsProvider');
  return ctx;
}
