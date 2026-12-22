import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter_tts/flutter_tts.dart';

abstract class TipitakaTtsEngine {
  Future<void> init();
  Future<List<Map<String, dynamic>>> getVoices();

  /// Speaks [text] and completes with `true` when finished naturally, or `false`
  /// if stopped/cancelled early.
  Future<bool> speak({
    required String text,
    required String bcp47,
    String? voiceUri,
    required double uiRate,
    required double pitch,
    required double volume,
  });

  Future<void> stop();
  Future<void> dispose();
}

TipitakaTtsEngine createPlatformTtsEngine() {
  if (!kIsWeb && Platform.isLinux) {
    return LinuxProcessTtsEngine();
  }
  return FlutterTtsEngine();
}

class FlutterTtsEngine implements TipitakaTtsEngine {
  final FlutterTts _tts = FlutterTts();
  bool _initialized = false;
  Completer<bool>? _activeSpeakCompleter;
  final Map<String, Map<String, String>> _voiceByUri = {};
  List<Map<String, dynamic>> _cachedVoices = const [];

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
      final c = _activeSpeakCompleter;
      if (c != null && !c.isCompleted) {
        c.complete(true);
      }
    });
    _tts.setCancelHandler(() {
      final c = _activeSpeakCompleter;
      if (c != null && !c.isCompleted) {
        c.complete(false);
      }
    });
    _tts.setErrorHandler((_) {
      final c = _activeSpeakCompleter;
      if (c != null && !c.isCompleted) {
        c.complete(true);
      }
    });
  }

  @override
  Future<List<Map<String, dynamic>>> getVoices() async {
    await init();
    if (_cachedVoices.isNotEmpty) return _cachedVoices;
    try {
      final raw = await _tts.getVoices;
      if (raw is List) {
        final out = <Map<String, dynamic>>[];
        for (final entry in raw) {
          if (entry is! Map) continue;
          final name = (entry['name'] ?? '').toString().trim();
          final locale = (entry['locale'] ?? '').toString().trim();
          if (name.isEmpty) continue;
          final uri = '$name::$locale';
          final quality = (entry['quality'] ?? '').toString().toLowerCase();
          final networkRequired = entry['network_required'] == true ||
              entry['networkRequired'] == true;
          _voiceByUri[uri] = {'name': name, 'locale': locale};
          out.add({
            'voiceURI': uri,
            'name': name,
            'lang': locale,
            'localService': !networkRequired,
            'quality': quality,
          });
        }
        _cachedVoices = out;
        return out;
      }
    } catch (_) {}
    return const [];
  }

  @override
  Future<bool> speak({
    required String text,
    required String bcp47,
    String? voiceUri,
    required double uiRate,
    required double pitch,
    required double volume,
  }) async {
    await init();
    final prev = _activeSpeakCompleter;
    if (prev != null && !prev.isCompleted) {
      prev.complete(false);
    }

    final completer = Completer<bool>();
    _activeSpeakCompleter = completer;

    final rate = (uiRate * 0.5).clamp(0.25, 1.0);
    final safePitch = pitch.clamp(0.5, 2.0);
    final safeVol = volume.clamp(0.0, 1.0);

    try {
      await _tts.setSpeechRate(rate);
      await _tts.setPitch(safePitch);
      await _tts.setVolume(safeVol);

      var voiceApplied = false;
      if (voiceUri != null && voiceUri.isNotEmpty) {
        if (_voiceByUri.isEmpty) {
          await getVoices();
        }
        final vMap = _voiceByUri[voiceUri];
        if (vMap != null) {
          await _tts.setVoice(vMap);
          voiceApplied = true;
        }
      }
      if (!voiceApplied) {
        await _tts.setLanguage(bcp47);
      }

      final res = await _tts.speak(text);
      if (!completer.isCompleted) {
        // awaitSpeakCompletion(true) resolves when speech finishes on most platforms.
        completer.complete(res != 0);
      }
    } catch (_) {
      if (!completer.isCompleted) {
        completer.complete(false);
      }
    }

    return completer.future;
  }

  @override
  Future<void> stop() async {
    final c = _activeSpeakCompleter;
    if (c != null && !c.isCompleted) {
      c.complete(false);
    }
    _activeSpeakCompleter = null;
    try {
      await _tts.stop();
    } catch (_) {}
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
  Future<bool> speak({
    required String text,
    required String bcp47,
    String? voiceUri,
    required double uiRate,
    required double pitch,
    required double volume,
  }) async {
    await init();
    final bin = _binary;
    if (bin == null) return false;

    _stopped = false;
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
      final code = await proc.exitCode;
      if (_activeProcess == proc) {
        _activeProcess = null;
      }
      return !_stopped && code == 0;
    } catch (_) {
      _activeProcess = null;
      return false;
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
