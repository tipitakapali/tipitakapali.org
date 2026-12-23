import 'dart:convert';
import 'dart:io';

import 'package:path/path.dart' as p;
import 'package:sqlite3/sqlite3.dart';

import '../services/tipitaka_core_reader.dart';

const Map<String, String> ttsLangIdToCode = {
  'english': 'en',
  'vietnamese': 'vi',
  'myanmar': 'my',
  'my_nissaya': 'my_nissaya',
  'sinhala': 'si',
  'chinese': 'zh',
  'khmer': 'km',
  'thai': 'th',
  'lao': 'lo',
  'tamil': 'ta',
  'hindi': 'hi',
  'german': 'de',
  'japanese': 'ja',
  'korean': 'ko',
  'indonesian': 'id',
  'nepali': 'ne',
  'bengali': 'be',
  'spanish': 'es',
  'french': 'fr',
  'portuguese': 'pt',
  'russian': 'ru',
  'czech': 'cs',
  'marathi': 'mr',
  'malay': 'ms',
  'kannada': 'kn',
  'gujarati': 'gu',
  'telugu': 'te',
};

const Map<String, String> ttsLangIdToBcp47 = {
  'english': 'en-US',
  'vietnamese': 'vi-VN',
  'myanmar': 'my-MM',
  'my_nissaya': 'my-MM',
  'sinhala': 'si-LK',
  'chinese': 'zh-CN',
  'khmer': 'km-KH',
  'thai': 'th-TH',
  'lao': 'lo-LA',
  'tamil': 'ta-IN',
  'hindi': 'hi-IN',
  'german': 'de-DE',
  'japanese': 'ja-JP',
  'korean': 'ko-KR',
  'indonesian': 'id-ID',
  'nepali': 'ne-NP',
  'bengali': 'bn-BD',
  'spanish': 'es-ES',
  'french': 'fr-FR',
  'portuguese': 'pt-PT',
  'russian': 'ru-RU',
  'czech': 'cs-CZ',
  'marathi': 'mr-IN',
  'malay': 'ms-MY',
  'kannada': 'kn-IN',
  'gujarati': 'gu-IN',
  'telugu': 'te-IN',
};

const Map<String, String> ttsLangIdToLabel = {
  'english': 'English',
  'vietnamese': 'Tiếng Việt',
  'myanmar': 'မြန်မာ',
  'my_nissaya': 'နိဿယ',
  'sinhala': 'සිංහල',
  'chinese': '中文',
  'khmer': 'ខ្មែរ',
  'thai': 'ไทย',
  'lao': 'ລາວ',
  'tamil': 'தமிழ்',
  'hindi': 'हिन्दी',
  'german': 'Deutsch',
  'japanese': '日本語',
  'korean': '한국어',
  'indonesian': 'Bahasa Indonesia',
  'nepali': 'नेपाली',
  'bengali': 'বাংলা',
  'spanish': 'Español',
  'french': 'Français',
  'portuguese': 'Português',
  'russian': 'Русский',
  'czech': 'Čeština',
  'marathi': 'मराठी',
  'malay': 'Bahasa Melayu',
  'kannada': 'ಕನ್ನಡ',
  'gujarati': 'ગુજરાતી',
  'telugu': 'తెలుగు',
};

class TtsQueueItem {
  final String bookCode;
  final int chapterIdx;
  final String para;
  final int pindex;
  final int? line;
  final String langId;
  final String langCode;
  final String text;
  final int chunkIndex;
  final int chunkTotal;
  final bool paraStart;

  const TtsQueueItem({
    required this.bookCode,
    required this.chapterIdx,
    required this.para,
    required this.pindex,
    required this.line,
    required this.langId,
    required this.langCode,
    required this.text,
    required this.chunkIndex,
    required this.chunkTotal,
    required this.paraStart,
  });

  Map<String, dynamic> toJson({required int index, required int total}) {
    return {
      'bookCode': bookCode,
      'chapterIdx': chapterIdx,
      'para': para,
      'pindex': pindex.toString(),
      'line': line,
      'langId': langId,
      'langCode': langCode,
      'langLabel': ttsLangIdToLabel[langId] ?? langId,
      'text': text,
      'index': index,
      'total': total,
    };
  }
}

class TtsParagraphTranslation {
  final int paraIndex;
  final String paraNum;
  final String? translation;
  final List<({int lineId, String text})> sentences;

  const TtsParagraphTranslation({
    required this.paraIndex,
    required this.paraNum,
    required this.translation,
    required this.sentences,
  });
}

final RegExp _leadingParaNumRe = RegExp(r'^\s*\d+\s*[.।၊။]\s*');
final RegExp _whitespaceRe = RegExp(r'\s+');
final RegExp _sentenceSplitRe = RegExp(
  r'[^.!?…。។၊।\n]+[.!?…。។၊।\n]+|[^.!?…。។၊।\n]+$',
);

String cleanSpokenText(String raw) {
  if (raw.isEmpty) return '';
  return raw.replaceAll(_whitespaceRe, ' ').replaceFirst(_leadingParaNumRe, '').trim();
}

List<String> chunkTextForTts(String text, {int maxLen = 220}) {
  final clean = cleanSpokenText(text);
  if (clean.isEmpty) return const [];
  if (clean.length <= maxLen) return [clean];

  final matches = _sentenceSplitRe.allMatches(clean);
  final sentences = matches.isEmpty
      ? [clean]
      : [for (final m in matches) (m.group(0) ?? '').trim()].where((s) => s.isNotEmpty).toList();

  final chunks = <String>[];
  var current = '';
  for (final part in sentences) {
    final candidate = current.isEmpty ? part : '$current $part';
    if (candidate.length <= maxLen) {
      current = candidate;
    } else {
      if (current.isNotEmpty) chunks.add(current);
      if (part.length <= maxLen) {
        current = part;
      } else {
        for (var i = 0; i < part.length; i += maxLen) {
          final end = (i + maxLen < part.length) ? i + maxLen : part.length;
          final slice = part.substring(i, end).trim();
          if (slice.isNotEmpty) chunks.add(slice);
        }
        current = '';
      }
    }
  }
  if (current.isNotEmpty) chunks.add(current);
  return chunks;
}

/// Builds an ordered TTS queue for a single chapter from decoded per-language
/// paragraph translations.
///
/// When [granularity] != `'para'`, sentences are interleaved across languages:
/// `S1 Lang A -> S1 Lang B -> S2 Lang A -> S2 Lang B`.
List<TtsQueueItem> buildChapterTtsQueueFromData({
  required String bookCode,
  required int chapterIdx,
  required List<String> langIds,
  required Map<String, Map<int, TtsParagraphTranslation>> byLangCode,
  String granularity = 'sentence',
  int? startPindex,
  String? startPara,
  int? startLine,
}) {
  if (langIds.isEmpty || byLangCode.isEmpty) return const [];

  final paraIndices = <int>{};
  for (final langId in langIds) {
    final code = ttsLangIdToCode[langId];
    if (code == null) continue;
    final map = byLangCode[code];
    if (map != null) paraIndices.addAll(map.keys);
  }
  if (paraIndices.isEmpty) return const [];
  final sortedParas = paraIndices.toList()..sort();

  var startIdx = 0;
  if (startPindex != null) {
    final exact = sortedParas.indexOf(startPindex);
    if (exact >= 0) {
      startIdx = exact;
    } else {
      final next = sortedParas.indexWhere((p) => p >= startPindex);
      startIdx = next >= 0 ? next : sortedParas.length - 1;
    }
  } else if (startPara != null && startPara.trim().isNotEmpty) {
    final cleanPara = startPara.trim();
    for (var i = 0; i < sortedParas.length; i++) {
      final pIdx = sortedParas[i];
      final matched = langIds.any((langId) {
        final code = ttsLangIdToCode[langId];
        final entry = code == null ? null : byLangCode[code]?[pIdx];
        return entry != null && entry.paraNum.trim() == cleanPara;
      });
      if (matched) {
        startIdx = i;
        break;
      }
    }
  }

  final items = <TtsQueueItem>[];
  final isSentenceMode = granularity != 'para';

  for (var i = startIdx; i < sortedParas.length; i++) {
    final pIdx = sortedParas[i];
    var paraNum = pIdx.toString();
    for (final langId in langIds) {
      final code = ttsLangIdToCode[langId];
      final entry = code == null ? null : byLangCode[code]?[pIdx];
      if (entry != null && entry.paraNum.trim().isNotEmpty) {
        paraNum = entry.paraNum.trim();
        break;
      }
    }

    if (isSentenceMode) {
      final lineIds = <int>{};
      for (final langId in langIds) {
        final code = ttsLangIdToCode[langId];
        final entry = code == null ? null : byLangCode[code]?[pIdx];
        if (entry != null) {
          for (final s in entry.sentences) {
            lineIds.add(s.lineId);
          }
        }
      }

      if (lineIds.isNotEmpty) {
        final sortedLines = lineIds.toList()..sort();
        var lineStartIdx = 0;
        if (i == startIdx && startLine != null) {
          final exactLine = sortedLines.indexOf(startLine);
          if (exactLine >= 0) {
            lineStartIdx = exactLine;
          } else {
            final nextLine = sortedLines.indexWhere((l) => l >= startLine);
            if (nextLine >= 0) lineStartIdx = nextLine;
          }
        }
        var isFirstInPara = true;
        for (var li = lineStartIdx; li < sortedLines.length; li++) {
          final lid = sortedLines[li];
          for (final langId in langIds) {
            final code = ttsLangIdToCode[langId];
            if (code == null) continue;
            final entry = byLangCode[code]?[pIdx];
            if (entry == null) continue;
            String? sentText;
            for (final s in entry.sentences) {
              if (s.lineId == lid) {
                sentText = s.text;
                break;
              }
            }
            if (sentText == null) continue;
            final chunks = chunkTextForTts(sentText);
            for (var ci = 0; ci < chunks.length; ci++) {
              items.add(TtsQueueItem(
                bookCode: bookCode,
                chapterIdx: chapterIdx,
                para: paraNum,
                pindex: pIdx,
                line: lid,
                langId: langId,
                langCode: code,
                text: chunks[ci],
                chunkIndex: ci,
                chunkTotal: chunks.length,
                paraStart: isFirstInPara && ci == 0,
              ));
            }
            if (chunks.isNotEmpty) isFirstInPara = false;
          }
        }
        continue;
      }
    }

    // Paragraph mode (or paragraph without sentence splits).
    var isFirstInPara = true;
    for (final langId in langIds) {
      final code = ttsLangIdToCode[langId];
      if (code == null) continue;
      final entry = byLangCode[code]?[pIdx];
      if (entry == null) continue;
      final raw = (entry.translation != null && entry.translation!.trim().isNotEmpty)
          ? entry.translation!
          : entry.sentences.map((s) => s.text).join(' ');
      final chunks = chunkTextForTts(raw);
      for (var ci = 0; ci < chunks.length; ci++) {
        items.add(TtsQueueItem(
          bookCode: bookCode,
          chapterIdx: chapterIdx,
          para: paraNum,
          pindex: pIdx,
          line: null,
          langId: langId,
          langCode: code,
          text: chunks[ci],
          chunkIndex: ci,
          chunkTotal: chunks.length,
          paraStart: isFirstInPara && ci == 0,
        ));
      }
      if (chunks.isNotEmpty) isFirstInPara = false;
    }
  }

  return items;
}

Future<({String title, int chapterCount})> loadBookTtsMetaFromDb(
  String dbDir,
  String bookCode,
) async {
  final tipiPath = p.join(dbDir, 'tipitaka.db');
  if (!File(tipiPath).existsSync()) {
    return (title: bookCode, chapterCount: 0);
  }
  final db = sqlite3.open(tipiPath, mode: OpenMode.readOnly);
  try {
    final rows = db.select(
      'SELECT title, chapter_count FROM books WHERE code = ? LIMIT 1',
      [bookCode],
    );
    if (rows.isEmpty) return (title: bookCode, chapterCount: 0);
    final r = rows.first;
    final title = (r['title'] ?? bookCode).toString();
    final count = (r['chapter_count'] as num?)?.toInt() ?? 0;
    return (title: title, chapterCount: count);
  } catch (_) {
    return (title: bookCode, chapterCount: 0);
  } finally {
    db.close();
  }
}

List<TtsQueueItem> loadChapterTtsQueueFromDb({
  required String dbDir,
  required String bookCode,
  required int chapterIdx,
  required List<String> langIds,
  String granularity = 'sentence',
  int? startPindex,
  String? startPara,
  int? startLine,
}) {
  final byLangCode = <String, Map<int, TtsParagraphTranslation>>{};

  for (final langId in langIds) {
    final code = ttsLangIdToCode[langId];
    if (code == null || byLangCode.containsKey(code)) continue;
    final dbPath = p.join(dbDir, 'translation_$code.db');
    if (!File(dbPath).existsSync()) continue;

    final db = sqlite3.open(dbPath, mode: OpenMode.readOnly);
    try {
      final langMap = <int, TtsParagraphTranslation>{};
      final v2Pack = TipitakaCoreReader.readChapterTranslationPack(db, bookCode, chapterIdx);
      if (v2Pack != null) {
        for (final item in v2Pack) {
          langMap[item.paraIndex] = TtsParagraphTranslation(
            paraIndex: item.paraIndex,
            paraNum: (item.paraNum ?? item.paraIndex.toString()).trim(),
            translation: item.translation,
            sentences: item.sentences,
          );
        }
      } else {
        final rows = db.select(
          'SELECT para_index, para_num, translation, sentences_json '
          'FROM paragraph_translations WHERE book_code = ? AND chapter_index = ? '
          'ORDER BY para_index ASC',
          [bookCode, chapterIdx],
        );
        for (final r in rows) {
          final pIdx = (r['para_index'] as num).toInt();
          final pNum = (r['para_num'] ?? pIdx.toString()).toString().trim();
          final sents = <({int lineId, String text})>[];
          final rawJson = r['sentences_json'];
          if (rawJson is String && rawJson.isNotEmpty) {
            try {
              final decoded = jsonDecode(rawJson);
              if (decoded is List) {
                for (final s in decoded) {
                  if (s is Map) {
                    final lid = (s['line_id'] as num?)?.toInt();
                    final txt = s['translation']?.toString();
                    if (lid != null && txt != null && txt.isNotEmpty) {
                      sents.add((lineId: lid, text: txt));
                    }
                  }
                }
              }
            } catch (_) {}
          }
          langMap[pIdx] = TtsParagraphTranslation(
            paraIndex: pIdx,
            paraNum: pNum,
            translation: r['translation']?.toString(),
            sentences: sents,
          );
        }
      }
      if (langMap.isNotEmpty) {
        byLangCode[code] = langMap;
      }
    } catch (_) {
      // Skip malformed/missing table gracefully.
    } finally {
      db.close();
    }
  }

  return buildChapterTtsQueueFromData(
    bookCode: bookCode,
    chapterIdx: chapterIdx,
    langIds: langIds,
    byLangCode: byLangCode,
    granularity: granularity,
    startPindex: startPindex,
    startPara: startPara,
    startLine: startLine,
  );
}

int? findNextStepIndex(List<TtsQueueItem> items, int currentIndex) {
  if (items.isEmpty || currentIndex < 0 || currentIndex >= items.length) return null;
  final cur = items[currentIndex];
  for (var i = currentIndex + 1; i < items.length; i++) {
    final it = items[i];
    if (cur.line != null) {
      if (it.pindex != cur.pindex || it.line != cur.line) return i;
    } else {
      if (it.pindex != cur.pindex) return i;
    }
  }
  return null;
}

int findPrevStepIndex(List<TtsQueueItem> items, int currentIndex) {
  if (items.isEmpty || currentIndex <= 0) return 0;
  final clamped = currentIndex.clamp(0, items.length - 1);
  final cur = items[clamped];
  bool sameUnit(TtsQueueItem a, TtsQueueItem b) {
    if (a.line != null || b.line != null) {
      return a.pindex == b.pindex && a.line == b.line;
    }
    return a.pindex == b.pindex;
  }

  var idx = clamped - 1;
  while (idx > 0 && sameUnit(items[idx], cur)) {
    idx--;
  }
  final target = items[idx];
  while (idx > 0 && sameUnit(items[idx - 1], target)) {
    idx--;
  }
  return idx;
}

int? findNextParaIndex(List<TtsQueueItem> items, int currentIndex) {
  if (items.isEmpty || currentIndex < 0 || currentIndex >= items.length) return null;
  final curPindex = items[currentIndex].pindex;
  for (var i = currentIndex + 1; i < items.length; i++) {
    if (items[i].pindex != curPindex) return i;
  }
  return null;
}

int findPrevParaIndex(List<TtsQueueItem> items, int currentIndex) {
  if (items.isEmpty || currentIndex <= 0) return 0;
  final clamped = currentIndex.clamp(0, items.length - 1);
  final curPindex = items[clamped].pindex;
  var idx = clamped - 1;
  while (idx > 0 && items[idx].pindex == curPindex) {
    idx--;
  }
  final targetPindex = items[idx].pindex;
  while (idx > 0 && items[idx - 1].pindex == targetPindex) {
    idx--;
  }
  return idx;
}
