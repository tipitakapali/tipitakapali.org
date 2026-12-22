import 'package:flutter_test/flutter_test.dart';
import 'package:tipitakapali_app/core/tts/tipitaka_tts_queue.dart';

void main() {
  group('buildChapterTtsQueueFromData', () {
    test('interleaves multiple languages sentence-by-sentence', () {
      final queue = buildChapterTtsQueueFromData(
        bookCode: 'vin01m.mul',
        chapterIdx: 0,
        langIds: const ['english', 'vietnamese'],
        granularity: 'sentence',
        byLangCode: {
          'en': {
            4: const TtsParagraphTranslation(
              paraIndex: 4,
              paraNum: '4',
              translation: 'First. Second.',
              sentences: [
                (lineId: 1, text: 'First.'),
                (lineId: 2, text: 'Second.'),
              ],
            ),
          },
          'vi': {
            4: const TtsParagraphTranslation(
              paraIndex: 4,
              paraNum: '4',
              translation: 'Thứ nhất. Thứ hai.',
              sentences: [
                (lineId: 1, text: 'Thứ nhất.'),
                (lineId: 2, text: 'Thứ hai.'),
              ],
            ),
          },
        },
      );

      expect(queue.length, 4);
      expect(
        queue.map((e) => '${e.line}:${e.langCode}:${e.text}').toList(),
        [
          '1:en:First.',
          '1:vi:Thứ nhất.',
          '2:en:Second.',
          '2:vi:Thứ hai.',
        ],
      );
      expect(queue[0].paraStart, isTrue);
      expect(queue[1].paraStart, isFalse);
    });

    test('starts from requested startPindex and startLine', () {
      final queue = buildChapterTtsQueueFromData(
        bookCode: 'vin01m.mul',
        chapterIdx: 0,
        langIds: const ['english'],
        granularity: 'sentence',
        startPindex: 2,
        startLine: 2,
        byLangCode: {
          'en': {
            1: const TtsParagraphTranslation(
              paraIndex: 1,
              paraNum: '1',
              translation: 'P1',
              sentences: [(lineId: 1, text: 'P1 S1.')],
            ),
            2: const TtsParagraphTranslation(
              paraIndex: 2,
              paraNum: '2',
              translation: 'P2',
              sentences: [
                (lineId: 1, text: 'P2 S1.'),
                (lineId: 2, text: 'P2 S2.'),
              ],
            ),
          },
        },
      );

      expect(queue.length, 1);
      expect(queue.first.text, 'P2 S2.');
    });

    test('findNextParaIndex and findPrevParaIndex jump by paragraph', () {
      final queue = buildChapterTtsQueueFromData(
        bookCode: 'vin01m.mul',
        chapterIdx: 0,
        langIds: const ['english'],
        granularity: 'sentence',
        byLangCode: {
          'en': {
            1: const TtsParagraphTranslation(
              paraIndex: 1,
              paraNum: '1',
              translation: 'P1',
              sentences: [(lineId: 1, text: 'A.'), (lineId: 2, text: 'B.')],
            ),
            2: const TtsParagraphTranslation(
              paraIndex: 2,
              paraNum: '2',
              translation: 'P2',
              sentences: [(lineId: 1, text: 'C.')],
            ),
          },
        },
      );

      expect(findNextParaIndex(queue, 0), 2);
      expect(findNextParaIndex(queue, 2), isNull);
      expect(findPrevParaIndex(queue, 2), 0);
      expect(findPrevParaIndex(queue, 1), 0);
    });

    test('findNextStepIndex and findPrevStepIndex step by sentence in Sentence Mode', () {
      final queue = buildChapterTtsQueueFromData(
        bookCode: 'vin01m.mul',
        chapterIdx: 0,
        langIds: const ['english', 'vietnamese'],
        granularity: 'sentence',
        byLangCode: {
          'en': {
            1: const TtsParagraphTranslation(
              paraIndex: 1,
              paraNum: '1',
              translation: 'P1',
              sentences: [(lineId: 1, text: 'A.'), (lineId: 2, text: 'B.')],
            ),
          },
          'vi': {
            1: const TtsParagraphTranslation(
              paraIndex: 1,
              paraNum: '1',
              translation: 'P1v',
              sentences: [(lineId: 1, text: 'Av.'), (lineId: 2, text: 'Bv.')],
            ),
          },
        },
      );

      expect(findNextStepIndex(queue, 0), 2);
      expect(findNextStepIndex(queue, 2), isNull);
      expect(findPrevStepIndex(queue, 3), 0);
    });
  });
}
