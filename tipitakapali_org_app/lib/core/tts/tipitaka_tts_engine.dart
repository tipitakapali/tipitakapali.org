import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_tts/flutter_tts.dart';

import 'tipitaka_tts_voice.dart';

class SpeakResult {
  final bool completed;
  final bool errored;
  final bool timedOut;
  final int elapsedMs;

  const SpeakResult({
    required this.completed,
    this.errored = false,
    this.timedOut = false,
    this.elapsedMs = 0,
  });
}

abstract class TipitakaTtsEngine {
  Future<void> init();
  Future<List<Map<String, dynamic>>> getVoices();
  void clearVoiceCache();

  Future<SpeakResult> speak({
    required String text,
    required String bcp47,
    String? voiceUri,
    required double uiRate,
    required double pitch,
    required double volume,
    void Function(int start, int end)? onProgress,
  });

  Future<void> stop();
  Future<void> dispose();
}

TipitakaTtsEngine createPlatformTtsEngine() {
  if (!kIsWeb && Platform.isAndroid) {
    return AndroidNativeTtsEngine();
  }
  if (!kIsWeb && (Platform.isIOS || Platform.isMacOS)) {
    return AppleNativeTtsEngine();
  }
  if (!kIsWeb && Platform.isLinux) {
    return LinuxProcessTtsEngine();
  }
  return FlutterTtsEngine();
}

class AndroidNativeTtsEngine implements TipitakaTtsEngine {
  static const MethodChannel _channel = MethodChannel('tipitakapali/android_tts');

  bool _initialized = false;
  int _utteranceSeq = 0;
  Completer<SpeakResult>? _activeCompleter;
  int? _activeSeq;
  DateTime? _activeStartedAt;
  void Function(int start, int end)? _activeOnProgress;

  List<TtsVoiceInfo> _parsedVoices = const [];
  final Map<String, TtsVoiceInfo> _voiceByUri = {};
  FlutterTtsEngine? _fallback;

  @override
  Future<void> init() async {
    if (_initialized) return;
    _initialized = true;
    _channel.setMethodCallHandler((call) async {
      if (call.method == 'onFinished' && call.arguments is Map) {
        final args = call.arguments as Map;
        final seq = (args['seq'] as num?)?.toInt();
        final cancelled = args['cancelled'] == true;
        final errored = args['errored'] == true;
        _completeActive(
          completed: !cancelled,
          errored: errored,
          expectedSeq: seq,
        );
      } else if (call.method == 'onProgress' && call.arguments is Map) {
        final args = call.arguments as Map;
        final seq = (args['seq'] as num?)?.toInt();
        final start = (args['start'] as num?)?.toInt();
        final end = (args['end'] as num?)?.toInt();
        if (seq != null && seq == _activeSeq && start != null && end != null) {
          _activeOnProgress?.call(start, end);
        }
      }
    });
  }

  void _completeActive({
    required bool completed,
    bool errored = false,
    bool timedOut = false,
    int? expectedSeq,
  }) {
    if (expectedSeq != null && expectedSeq != _activeSeq) return;
    final c = _activeCompleter;
    if (c == null || c.isCompleted) return;
    final elapsed = _activeStartedAt != null
        ? DateTime.now().difference(_activeStartedAt!).inMilliseconds
        : 0;
    _activeCompleter = null;
    _activeSeq = null;
    _activeStartedAt = null;
    _activeOnProgress = null;
    c.complete(SpeakResult(
      completed: completed,
      errored: errored,
      timedOut: timedOut,
      elapsedMs: elapsed,
    ));
  }

  @override
  void clearVoiceCache() {
    _parsedVoices = const [];
    _voiceByUri.clear();
    _fallback?.clearVoiceCache();
  }

  Future<List<TtsVoiceInfo>> _loadParsedVoices() async {
    await init();
    if (_parsedVoices.isNotEmpty) return _parsedVoices;
    try {
      final raw = await _channel.invokeMethod<List<dynamic>>('listVoices');
      if (raw != null) {
        final parsed = parseSystemVoices(raw);
        _parsedVoices = parsed;
        _voiceByUri.clear();
        for (final v in parsed) {
          _voiceByUri[v.uri] = v;
        }
        return parsed;
      }
    } on MissingPluginException {
      return const [];
    } catch (_) {}
    return const [];
  }

  @override
  Future<List<Map<String, dynamic>>> getVoices() async {
    if (_fallback != null) return _fallback!.getVoices();
    final parsed = await _loadParsedVoices();
    return parsed.map((v) => v.toBridgeMap()).toList();
  }

  @override
  Future<SpeakResult> speak({
    required String text,
    required String bcp47,
    String? voiceUri,
    required double uiRate,
    required double pitch,
    required double volume,
    void Function(int start, int end)? onProgress,
  }) async {
    if (_fallback != null) {
      return _fallback!.speak(
        text: text,
        bcp47: bcp47,
        voiceUri: voiceUri,
        uiRate: uiRate,
        pitch: pitch,
        volume: volume,
        onProgress: onProgress,
      );
    }

    await init();
    if (_activeCompleter != null && !_activeCompleter!.isCompleted) {
      _completeActive(completed: false);
    }

    final seq = ++_utteranceSeq;
    final completer = Completer<SpeakResult>();
    _activeCompleter = completer;
    _activeSeq = seq;
    _activeStartedAt = DateTime.now();
    _activeOnProgress = onProgress;

    final timeoutMs =
        ((text.length * 190 / uiRate.clamp(0.5, 2.0)).round() + 6000)
            .clamp(6000, 240000);
    final timer = Timer(Duration(milliseconds: timeoutMs), () {
      if (seq == _activeSeq && !completer.isCompleted) {
        unawaited(_channel.invokeMethod('stop').catchError((_) {}));
        _completeActive(completed: true, timedOut: true, expectedSeq: seq);
      }
    });

    try {
      TtsVoiceInfo? chosen;
      if (voiceUri != null && voiceUri.isNotEmpty) {
        if (_voiceByUri.isEmpty) await _loadParsedVoices();
        chosen = _voiceByUri[voiceUri];
      }

      final res = await _channel.invokeMethod<dynamic>('speak', {
        'text': text,
        'bcp47': bcp47,
        if (chosen != null) 'voiceName': chosen.rawName,
        if (chosen != null) 'voiceLocale': chosen.locale,
        'rate': uiRate.clamp(0.5, 2.0),
        'pitch': pitch.clamp(0.5, 2.0),
        'volume': volume.clamp(0.0, 1.0),
        'seq': seq,
      });

      final ok = res is Map ? res['ok'] == true : res == true;
      if (!ok && seq == _activeSeq && !completer.isCompleted) {
        _completeActive(completed: true, errored: true, expectedSeq: seq);
      }
    } on MissingPluginException {
      timer.cancel();
      _activeCompleter = null;
      _activeSeq = null;
      _activeStartedAt = null;
      _activeOnProgress = null;
      _fallback = FlutterTtsEngine();
      return _fallback!.speak(
        text: text,
        bcp47: bcp47,
        voiceUri: voiceUri,
        uiRate: uiRate,
        pitch: pitch,
        volume: volume,
        onProgress: onProgress,
      );
    } catch (_) {
      if (seq == _activeSeq && !completer.isCompleted) {
        _completeActive(completed: true, errored: true, expectedSeq: seq);
      }
    }

    final result = await completer.future;
    timer.cancel();
    return result;
  }

  @override
  Future<void> stop() async {
    if (_fallback != null) {
      await _fallback!.stop();
      return;
    }
    final hadActive =
        _activeCompleter != null && !_activeCompleter!.isCompleted;
    _utteranceSeq++;
    _completeActive(completed: false);
    try {
      await _channel.invokeMethod('stop');
    } catch (_) {}
    if (hadActive) {
      await Future<void>.delayed(const Duration(milliseconds: 80));
    }
  }

  @override
  Future<void> dispose() async {
    await stop();
    await _fallback?.dispose();
  }
}

class AppleNativeTtsEngine implements TipitakaTtsEngine {
  static const MethodChannel _channel = MethodChannel('tipitakapali/apple_tts');

  bool _initialized = false;
  int _utteranceSeq = 0;
  Completer<SpeakResult>? _activeCompleter;
  int? _activeSeq;
  DateTime? _activeStartedAt;
  void Function(int start, int end)? _activeOnProgress;

  List<TtsVoiceInfo> _parsedVoices = const [];
  final Map<String, TtsVoiceInfo> _voiceByUri = {};
  FlutterTtsEngine? _fallback;

  @override
  Future<void> init() async {
    if (_initialized) return;
    _initialized = true;
    _channel.setMethodCallHandler((call) async {
      if (call.method == 'onFinished' && call.arguments is Map) {
        final args = call.arguments as Map;
        final seq = (args['seq'] as num?)?.toInt();
        final cancelled = args['cancelled'] == true;
        _completeActive(
          completed: !cancelled,
          expectedSeq: seq,
        );
      } else if (call.method == 'onProgress' && call.arguments is Map) {
        final args = call.arguments as Map;
        final seq = (args['seq'] as num?)?.toInt();
        final start = (args['start'] as num?)?.toInt();
        final end = (args['end'] as num?)?.toInt();
        if (seq != null && seq == _activeSeq && start != null && end != null) {
          _activeOnProgress?.call(start, end);
        }
      }
    });
  }

  void _completeActive({
    required bool completed,
    bool errored = false,
    bool timedOut = false,
    int? expectedSeq,
  }) {
    if (expectedSeq != null && expectedSeq != _activeSeq) return;
    final c = _activeCompleter;
    if (c == null || c.isCompleted) return;
    final elapsed = _activeStartedAt != null
        ? DateTime.now().difference(_activeStartedAt!).inMilliseconds
        : 0;
    _activeCompleter = null;
    _activeSeq = null;
    _activeStartedAt = null;
    _activeOnProgress = null;
    c.complete(SpeakResult(
      completed: completed,
      errored: errored,
      timedOut: timedOut,
      elapsedMs: elapsed,
    ));
  }

  @override
  void clearVoiceCache() {
    _parsedVoices = const [];
    _voiceByUri.clear();
    _fallback?.clearVoiceCache();
  }

  Future<List<TtsVoiceInfo>> _loadParsedVoices() async {
    await init();
    if (_parsedVoices.isNotEmpty) return _parsedVoices;
    try {
      final raw = await _channel.invokeMethod<List<dynamic>>('listVoices');
      if (raw != null) {
        final parsed = parseSystemVoices(raw);
        _parsedVoices = parsed;
        _voiceByUri.clear();
        for (final v in parsed) {
          _voiceByUri[v.uri] = v;
        }
        return parsed;
      }
    } on MissingPluginException {
      return const [];
    } catch (_) {}
    return const [];
  }

  @override
  Future<List<Map<String, dynamic>>> getVoices() async {
    if (_fallback != null) return _fallback!.getVoices();
    final parsed = await _loadParsedVoices();
    return parsed.map((v) => v.toBridgeMap()).toList();
  }

  @override
  Future<SpeakResult> speak({
    required String text,
    required String bcp47,
    String? voiceUri,
    required double uiRate,
    required double pitch,
    required double volume,
    void Function(int start, int end)? onProgress,
  }) async {
    if (_fallback != null) {
      return _fallback!.speak(
        text: text,
        bcp47: bcp47,
        voiceUri: voiceUri,
        uiRate: uiRate,
        pitch: pitch,
        volume: volume,
        onProgress: onProgress,
      );
    }

    await init();
    if (_activeCompleter != null && !_activeCompleter!.isCompleted) {
      _completeActive(completed: false);
    }

    final seq = ++_utteranceSeq;
    final completer = Completer<SpeakResult>();
    _activeCompleter = completer;
    _activeSeq = seq;
    _activeStartedAt = DateTime.now();
    _activeOnProgress = onProgress;

    final timeoutMs =
        ((text.length * 190 / uiRate.clamp(0.5, 2.0)).round() + 6000)
            .clamp(6000, 240000);
    final timer = Timer(Duration(milliseconds: timeoutMs), () {
      if (seq == _activeSeq && !completer.isCompleted) {
        unawaited(_channel.invokeMethod('stop').catchError((_) {}));
        _completeActive(completed: true, timedOut: true, expectedSeq: seq);
      }
    });

    try {
      final isAuto = voiceUri == null || voiceUri.isEmpty;
      final isExplicitSiri = voiceUri == appleSystemSiriVoiceId;
      final useSystemSiri = isAuto || isExplicitSiri;

      final voices = await _loadParsedVoices();
      TtsVoiceInfo? chosen;
      if (!useSystemSiri) {
        chosen = _voiceByUri[voiceUri];
      }
      final fallbackVoice = pickBestVoiceForLocale(
        voices,
        bcp47,
        systemLocale: Platform.localeName,
        excludeSystemSiri: true,
      );

      final ok = await _channel.invokeMethod<bool>('speak', {
        'text': text,
        'bcp47': bcp47,
        'useSystemSiri': useSystemSiri,
        'forceSystemSiri': isExplicitSiri,
        if (!useSystemSiri && chosen != null && chosen.identifier.isNotEmpty)
          'identifier': chosen.identifier,
        if (fallbackVoice != null && fallbackVoice.identifier.isNotEmpty)
          'fallbackIdentifier': fallbackVoice.identifier,
        'rate': uiRate.clamp(0.5, 2.0),
        'pitch': pitch.clamp(0.5, 2.0),
        'volume': volume.clamp(0.0, 1.0),
        'seq': seq,
      });

      if (ok != true && seq == _activeSeq && !completer.isCompleted) {
        _completeActive(completed: true, errored: true, expectedSeq: seq);
      }
    } on MissingPluginException {
      timer.cancel();
      _activeCompleter = null;
      _activeSeq = null;
      _activeStartedAt = null;
      _fallback = FlutterTtsEngine();
      return _fallback!.speak(
        text: text,
        bcp47: bcp47,
        voiceUri: voiceUri,
        uiRate: uiRate,
        pitch: pitch,
        volume: volume,
      );
    } catch (_) {
      if (seq == _activeSeq && !completer.isCompleted) {
        _completeActive(completed: true, errored: true, expectedSeq: seq);
      }
    }

    final result = await completer.future;
    timer.cancel();
    return result;
  }

  @override
  Future<void> stop() async {
    if (_fallback != null) {
      await _fallback!.stop();
      return;
    }
    final hadActive =
        _activeCompleter != null && !_activeCompleter!.isCompleted;
    _utteranceSeq++;
    _completeActive(completed: false);
    try {
      await _channel.invokeMethod('stop');
    } catch (_) {}
    if (hadActive) {
      await Future<void>.delayed(const Duration(milliseconds: 80));
    }
  }

  @override
  Future<void> dispose() async {
    await stop();
    await _fallback?.dispose();
  }
}

class FlutterTtsEngine implements TipitakaTtsEngine {
  final FlutterTts _tts = FlutterTts();
  bool _initialized = false;
  int _utteranceSeq = 0;
  Completer<SpeakResult>? _activeCompleter;
  int? _activeSeq;
  DateTime? _activeStartedAt;
  void Function(int start, int end)? _activeOnProgress;

  List<TtsVoiceInfo> _parsedVoices = const [];
  final Map<String, TtsVoiceInfo> _voiceByUri = {};

  double? _appliedRate;
  double? _appliedPitch;
  double? _appliedVolume;
  String? _appliedVoiceKey;

  @override
  Future<void> init() async {
    if (_initialized) return;
    _initialized = true;

    try {
      await _tts.awaitSpeakCompletion(true);
    } catch (_) {}

    if (!kIsWeb && Platform.isIOS) {
      try {
        await _tts.setSharedInstance(true);
        await _tts.setIosAudioCategory(
          IosTextToSpeechAudioCategory.playback,
          [
            IosTextToSpeechAudioCategoryOptions.allowBluetooth,
            IosTextToSpeechAudioCategoryOptions.allowBluetoothA2DP,
            IosTextToSpeechAudioCategoryOptions.defaultToSpeaker,
          ],
          IosTextToSpeechAudioMode.spokenAudio,
        );
      } catch (_) {}
    }

    _tts.setCompletionHandler(() {
      _completeActive(completed: true);
    });
    _tts.setCancelHandler(() {
      _completeActive(completed: false);
    });
    _tts.setErrorHandler((_) {
      _completeActive(completed: true, errored: true);
    });
    _tts.setProgressHandler((_, start, end, _) {
      _activeOnProgress?.call(start, end);
    });
  }

  void _completeActive({
    required bool completed,
    bool errored = false,
    bool timedOut = false,
    int? expectedSeq,
  }) {
    if (expectedSeq != null && expectedSeq != _activeSeq) return;
    final c = _activeCompleter;
    if (c == null || c.isCompleted) return;
    final elapsed = _activeStartedAt != null
        ? DateTime.now().difference(_activeStartedAt!).inMilliseconds
        : 0;
    _activeCompleter = null;
    _activeSeq = null;
    _activeStartedAt = null;
    _activeOnProgress = null;
    c.complete(SpeakResult(
      completed: completed,
      errored: errored,
      timedOut: timedOut,
      elapsedMs: elapsed,
    ));
  }

  @override
  void clearVoiceCache() {
    _parsedVoices = const [];
    _voiceByUri.clear();
    _appliedVoiceKey = null;
  }

  Future<List<TtsVoiceInfo>> _loadParsedVoices() async {
    await init();
    if (_parsedVoices.isNotEmpty) return _parsedVoices;
    try {
      final raw = await _tts.getVoices;
      if (raw is List) {
        final parsed = parseSystemVoices(raw);
        _parsedVoices = parsed;
        _voiceByUri.clear();
        for (final v in parsed) {
          _voiceByUri[v.uri] = v;
        }
        return parsed;
      }
    } catch (_) {}
    return const [];
  }

  @override
  Future<List<Map<String, dynamic>>> getVoices() async {
    final parsed = await _loadParsedVoices();
    return parsed.map((v) => v.toBridgeMap()).toList();
  }

  @override
  Future<SpeakResult> speak({
    required String text,
    required String bcp47,
    String? voiceUri,
    required double uiRate,
    required double pitch,
    required double volume,
    void Function(int start, int end)? onProgress,
  }) async {
    await init();

    if (_activeCompleter != null && !_activeCompleter!.isCompleted) {
      _completeActive(completed: false);
    }

    final seq = ++_utteranceSeq;
    final completer = Completer<SpeakResult>();
    _activeCompleter = completer;
    _activeSeq = seq;
    _activeStartedAt = DateTime.now();
    _activeOnProgress = onProgress;

    final rate = (uiRate * 0.5).clamp(0.25, 1.0);
    final safePitch = pitch.clamp(0.5, 2.0);
    final safeVol = volume.clamp(0.0, 1.0);

    final timeoutMs =
        ((text.length * 190 / uiRate.clamp(0.5, 2.0)).round() + 6000)
            .clamp(6000, 240000);
    final timer = Timer(Duration(milliseconds: timeoutMs), () {
      if (seq == _activeSeq && !completer.isCompleted) {
        unawaited(_tts.stop().catchError((_) {}));
        _completeActive(completed: true, timedOut: true, expectedSeq: seq);
      }
    });

    try {
      if (_appliedRate != rate) {
        await _tts.setSpeechRate(rate);
        _appliedRate = rate;
      }
      if (_appliedPitch != safePitch) {
        await _tts.setPitch(safePitch);
        _appliedPitch = safePitch;
      }
      if (_appliedVolume != safeVol) {
        await _tts.setVolume(safeVol);
        _appliedVolume = safeVol;
      }

      TtsVoiceInfo? chosen;
      if (voiceUri != null && voiceUri.isNotEmpty) {
        if (_voiceByUri.isEmpty) await _loadParsedVoices();
        chosen = _voiceByUri[voiceUri];
      } else {
        final voices = await _loadParsedVoices();
        final sysLoc = !kIsWeb ? Platform.localeName : null;
        chosen = pickBestVoiceForLocale(voices, bcp47, systemLocale: sysLoc);
      }

      final desiredVoiceKey = chosen != null ? chosen.uri : 'lang::$bcp47';
      if (_appliedVoiceKey != desiredVoiceKey) {
        if (chosen != null) {
          final vRes = await _tts.setVoice({
            'name': chosen.rawName,
            'locale': chosen.locale,
            if (chosen.identifier.isNotEmpty) 'identifier': chosen.identifier,
          });
          if (vRes == 0) {
            await _tts.setLanguage(bcp47);
          }
        } else {
          await _tts.setLanguage(bcp47);
        }
        _appliedVoiceKey = desiredVoiceKey;
      }

      final res = await _tts.speak(text);
      if (seq == _activeSeq && !completer.isCompleted) {
        _completeActive(
          completed: res != 0,
          errored: res == 0,
          expectedSeq: seq,
        );
      }
    } catch (_) {
      if (seq == _activeSeq && !completer.isCompleted) {
        _completeActive(completed: true, errored: true, expectedSeq: seq);
      }
    } finally {
      timer.cancel();
    }

    return completer.future;
  }

  @override
  Future<void> stop() async {
    final hadActive =
        _activeCompleter != null && !_activeCompleter!.isCompleted;
    _utteranceSeq++;
    _completeActive(completed: false);
    try {
      await _tts.stop();
    } catch (_) {}
    if (hadActive) {
      await Future<void>.delayed(const Duration(milliseconds: 80));
    }
  }

  @override
  Future<void> dispose() async {
    await stop();
  }
}

class LinuxProcessTtsEngine implements TipitakaTtsEngine {
  String? _binary;
  Process? _activeProcess;
  bool _stopped = false;

  @override
  Future<void> init() async {
    if (_binary != null) return;
    for (final candidate in const ['spd-say', 'espeak-ng', 'espeak']) {
      try {
        final res = await Process.run('which', [candidate]);
        if (res.exitCode == 0 && res.stdout.toString().trim().isNotEmpty) {
          _binary = candidate;
          break;
        }
      } catch (_) {}
    }
  }

  @override
  Future<List<Map<String, dynamic>>> getVoices() async => const [];

  @override
  void clearVoiceCache() {}

  @override
  Future<SpeakResult> speak({
    required String text,
    required String bcp47,
    String? voiceUri,
    required double uiRate,
    required double pitch,
    required double volume,
    void Function(int start, int end)? onProgress,
  }) async {
    await init();
    final bin = _binary;
    if (bin == null) {
      return const SpeakResult(completed: true, errored: true, elapsedMs: 0);
    }

    _stopped = false;
    final startedAt = DateTime.now();
    final lang = bcp47.split('-').first;
    final List<String> args;
    if (bin == 'spd-say') {
      final spdRate = ((uiRate - 1.0) * 100).round().clamp(-100, 100);
      args = ['--wait', '-l', lang, '-r', '$spdRate', text];
    } else {
      final wpm = (165 * uiRate).round().clamp(80, 400);
      args = ['-v', lang, '-s', '$wpm', text];
    }

    try {
      final proc = await Process.start(bin, args);
      _activeProcess = proc;
      final timeoutMs =
          ((text.length * 190 / uiRate.clamp(0.5, 2.0)).round() + 6000)
              .clamp(6000, 240000);
      var timedOut = false;
      final code = await proc.exitCode.timeout(
        Duration(milliseconds: timeoutMs),
        onTimeout: () {
          timedOut = true;
          try {
            proc.kill();
          } catch (_) {}
          return -1;
        },
      );
      if (_activeProcess == proc) {
        _activeProcess = null;
      }
      final elapsed = DateTime.now().difference(startedAt).inMilliseconds;
      return SpeakResult(
        completed: !_stopped,
        errored: !_stopped && !timedOut && code != 0,
        timedOut: timedOut,
        elapsedMs: elapsed,
      );
    } catch (_) {
      _activeProcess = null;
      final elapsed = DateTime.now().difference(startedAt).inMilliseconds;
      return SpeakResult(completed: true, errored: true, elapsedMs: elapsed);
    }
  }

  @override
  Future<void> stop() async {
    _stopped = true;
    final proc = _activeProcess;
    _activeProcess = null;
    if (proc != null) {
      try {
        proc.kill();
      } catch (_) {}
    }
  }

  @override
  Future<void> dispose() async {
    await stop();
  }
}
