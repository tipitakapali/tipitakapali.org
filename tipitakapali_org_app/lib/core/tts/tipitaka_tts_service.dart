import 'dart:async';
import 'dart:io';

import 'package:audio_service/audio_service.dart';
import 'package:audio_session/audio_session.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart' show rootBundle;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path_provider/path_provider.dart';
import 'package:wakelock_plus/wakelock_plus.dart';

import 'tipitaka_tts_engine.dart';
import 'tipitaka_tts_queue.dart';

final tipitakaTtsServiceProvider = Provider<TipitakaTtsService>((ref) {
  return TipitakaTtsService.instance;
});

class TipitakaTtsService {
  TipitakaTtsService._();
  static final TipitakaTtsService instance = TipitakaTtsService._();

  TipitakaTtsAudioHandler? _handler;
  Future<void>? _initFuture;
  String _dbDir = '';

  void setDbDir(String dbDir) {
    _dbDir = dbDir;
    _handler?.setDbDir(dbDir);
  }

  Future<TipitakaTtsAudioHandler> ensureInitialized({String? dbDir}) async {
    if (dbDir != null && dbDir.isNotEmpty) {
      _dbDir = dbDir;
    }
    if (_handler != null) {
      if (_dbDir.isNotEmpty) _handler!.setDbDir(_dbDir);
      return _handler!;
    }
    if (_initFuture != null) {
      await _initFuture;
      if (_dbDir.isNotEmpty) _handler?.setDbDir(_dbDir);
      return _handler!;
    }

    _initFuture = _initInternal();
    await _initFuture;
    if (_dbDir.isNotEmpty) _handler?.setDbDir(_dbDir);
    return _handler!;
  }

  Future<void> _initInternal() async {
    final handler = TipitakaTtsAudioHandler(dbDir: _dbDir);
    final useAudioService =
        !kIsWeb && (Platform.isAndroid || Platform.isIOS || Platform.isMacOS);
    if (useAudioService) {
      try {
        _handler = await AudioService.init(
          builder: () => handler,
          config: const AudioServiceConfig(
            androidNotificationChannelId: 'org.tipitakapali.android.channel.tts',
            androidNotificationChannelName: 'Tipiṭaka Read Aloud',
            androidNotificationOngoing: false,
            androidStopForegroundOnPause: false,
            androidNotificationIcon: 'mipmap/ic_launcher',
          ),
        );
        return;
      } catch (_) {
        _initFuture = null;
      }
    }
    _handler = handler;
  }

  Stream<Map<String, dynamic>> get stateStream {
    final h = _handler;
    if (h != null) return h.stateStream;
    return const Stream.empty();
  }

  Stream<Map<String, dynamic>> get wordProgressStream {
    final h = _handler;
    if (h != null) return h.wordProgressStream;
    return const Stream.empty();
  }

  Map<String, dynamic> get currentStatePayload =>
      _handler?.currentStatePayload ?? const {'active': false};

  Future<List<Map<String, dynamic>>> getVoices() async {
    final h = await ensureInitialized();
    return h.getVoices();
  }

  Future<void> startFromWeb(Map<String, dynamic> args) async {
    final h = await ensureInitialized();
    await h.startFromWeb(args);
  }

  Future<void> togglePlayPause() async {
    final h = await ensureInitialized();
    await h.togglePlayPause();
  }

  Future<void> pause() async {
    final h = await ensureInitialized();
    await h.pause();
  }

  Future<void> play() async {
    final h = await ensureInitialized();
    await h.play();
  }

  Future<void> stop() async {
    final h = _handler;
    if (h == null) return;
    await h.stop();
  }

  Future<void> nextPara() async {
    final h = await ensureInitialized();
    await h.skipToNext();
  }

  Future<void> prevPara() async {
    final h = await ensureInitialized();
    await h.skipToPrevious();
  }

  Future<void> updateSettings(Map<String, dynamic> args) async {
    final h = await ensureInitialized();
    await h.updateSettings(args);
  }
}

class TipitakaTtsAudioHandler extends BaseAudioHandler with QueueHandler {
  TipitakaTtsAudioHandler({
    String dbDir = '',
    TipitakaTtsEngine? engine,
  })  : this._withDbDir(dbDir, engine ?? createPlatformTtsEngine());

  TipitakaTtsAudioHandler._withDbDir(this._dbDir, this._engine);

  String _dbDir;
  final TipitakaTtsEngine _engine;
  final StreamController<Map<String, dynamic>> _stateController =
      StreamController<Map<String, dynamic>>.broadcast();
  final StreamController<Map<String, dynamic>> _wordProgressController =
      StreamController<Map<String, dynamic>>.broadcast();

  AudioSession? _audioSession;
  StreamSubscription<AudioInterruptionEvent>? _interruptionSub;
  StreamSubscription<void>? _noisySub;

  bool _active = false;
  bool _playing = false;
  bool _paused = false;
  bool _advancing = false;
  bool _pausedByInterruption = false;
  bool _audioFocusActive = false;
  int _consecutiveFailures = 0;
  String? _errorNotice;
  Uri? _artworkUri;
  String _lastMediaSig = '';
  String _lastStateSig = '';

  String _bookCode = '';
  String _bookTitle = '';
  int _chapterIdx = 0;
  int _chapterCount = 0;
  String _granularity = 'sentence';
  List<String> _langIds = const [];
  Map<String, String> _voices = const {};
  double _rate = 1.0;
  double _pitch = 1.0;
  double _volume = 1.0;

  List<TtsQueueItem> _items = const [];
  int _index = 0;
  int _speakEpoch = 0;

  Stream<Map<String, dynamic>> get stateStream => _stateController.stream;
  Stream<Map<String, dynamic>> get wordProgressStream =>
      _wordProgressController.stream;

  void setDbDir(String dbDir) {
    _dbDir = dbDir;
  }

  Map<String, dynamic> get currentStatePayload {
    final cur = (_active && _items.isNotEmpty && _index >= 0 && _index < _items.length)
        ? _items[_index].toJson(index: _index, total: _items.length)
        : null;
    return {
      'active': _active,
      'playing': _playing,
      'paused': _paused,
      'advancing': _advancing,
      'bookCode': _bookCode,
      'bookTitle': _bookTitle,
      'chapterIdx': _chapterIdx,
      'langIds': _langIds,
      'current': cur,
      if (_errorNotice != null) 'error': _errorNotice,
    };
  }

  Future<void> _ensureAudioSession() async {
    if (_audioSession != null) return;
    try {
      final session = await AudioSession.instance;
      await session.configure(
        const AudioSessionConfiguration(
          avAudioSessionCategory: AVAudioSessionCategory.playback,
          avAudioSessionCategoryOptions: AVAudioSessionCategoryOptions.none,
          avAudioSessionMode: AVAudioSessionMode.spokenAudio,
          androidAudioAttributes: AndroidAudioAttributes(
            contentType: AndroidAudioContentType.speech,
            usage: AndroidAudioUsage.media,
          ),
          androidAudioFocusGainType:
              AndroidAudioFocusGainType.gainTransientMayDuck,
          androidWillPauseWhenDucked: false,
        ),
      );
      _interruptionSub = session.interruptionEventStream.listen((event) {
        if (event.type == AudioInterruptionType.duck) return;
        if (event.begin) {
          if (_active && _playing && !_paused) {
            _pausedByInterruption = true;
            unawaited(pause());
          }
        } else if (_pausedByInterruption &&
            event.type == AudioInterruptionType.pause) {
          _pausedByInterruption = false;
          if (_active && _paused) {
            unawaited(play());
          }
        }
      });
      _noisySub = session.becomingNoisyEventStream.listen((_) {
        if (_active && _playing && !_paused) {
          unawaited(pause());
        }
      });
      _audioSession = session;
    } catch (_) {}
  }

  Future<Uri?> _ensureArtworkUri() async {
    try {
      final cached = _artworkUri;
      if (cached != null && File.fromUri(cached).existsSync()) {
        return cached;
      }
      Directory dir;
      try {
        dir = await getApplicationSupportDirectory();
      } catch (_) {
        dir = await getTemporaryDirectory();
      }
      final file = File('${dir.path}/tipitakapali_tts_artwork_v1.png');
      if (!await file.exists() || await file.length() == 0) {
        final data = await rootBundle.load('assets/icons/tts_artwork.png');
        await file.writeAsBytes(
          data.buffer.asUint8List(data.offsetInBytes, data.lengthInBytes),
          flush: true,
        );
      }
      _artworkUri = file.uri;
      return _artworkUri;
    } catch (_) {
      return null;
    }
  }

  Future<void> _setAudioFocus(bool active) async {
    if (_audioFocusActive == active) return;
    _audioFocusActive = active;
    try {
      await _audioSession?.setActive(active);
    } catch (_) {}
  }

  Future<List<Map<String, dynamic>>> getVoices() => _engine.getVoices();

  Future<void> startFromWeb(Map<String, dynamic> args) async {
    if (_dbDir.isEmpty) return;
    final bookCode = (args['bookCode'] ?? '').toString().trim();
    if (bookCode.isEmpty) return;

    final chapterIdx = (args['chapterIdx'] as num?)?.toInt() ?? 0;
    final startPara = args['startPara']?.toString();
    final startPindex = int.tryParse((args['startPindex'] ?? '').toString());
    final startLine = int.tryParse((args['startLine'] ?? '').toString());
    final granularity = (args['granularity'] ?? 'sentence').toString();
    final rawLangIds = args['langIds'];
    final langIds = rawLangIds is List
        ? rawLangIds.map((e) => e.toString()).where((e) => e.isNotEmpty).toList()
        : <String>[];
    if (langIds.isEmpty) return;

    final rawVoices = args['voices'];
    final voices = <String, String>{};
    if (rawVoices is Map) {
      rawVoices.forEach((k, v) {
        if (k != null && v != null && v.toString().isNotEmpty) {
          voices[k.toString()] = v.toString();
        }
      });
    }

    _rate = ((args['rate'] as num?)?.toDouble() ?? 1.0).clamp(0.5, 2.0);
    _pitch = ((args['pitch'] as num?)?.toDouble() ?? 1.0).clamp(0.0, 2.0);
    _volume = ((args['volume'] as num?)?.toDouble() ?? 1.0).clamp(0.0, 1.0);

    _speakEpoch++;
    await _engine.stop();

    final meta = await loadBookTtsMetaFromDb(_dbDir, bookCode);
    _bookCode = bookCode;
    final argTitle = (args['bookTitle'] ?? '').toString().trim();
    _bookTitle = (argTitle.isNotEmpty && argTitle != bookCode)
        ? argTitle
        : meta.title;
    _chapterIdx = chapterIdx;
    _chapterCount = meta.chapterCount;
    _granularity = granularity;
    _langIds = langIds;
    _voices = voices;

    final queue = loadChapterTtsQueueFromDb(
      dbDir: _dbDir,
      bookCode: _bookCode,
      chapterIdx: _chapterIdx,
      langIds: _langIds,
      granularity: _granularity,
      startPindex: startPindex,
      startPara: startPara,
      startLine: startLine,
    );

    if (queue.isEmpty) {
      await stop();
      return;
    }

    _items = queue;
    _index = 0;
    _active = true;
    _playing = true;
    _paused = false;
    _advancing = false;
    _pausedByInterruption = false;
    _consecutiveFailures = 0;
    _errorNotice = null;
    _lastMediaSig = '';
    _lastStateSig = '';

    await _ensureAudioSession();
    await _ensureArtworkUri();
    await _setAudioFocus(true);
    _setWakelock(true);
    _emitState();
    unawaited(_speakCurrent(_speakEpoch));
  }

  Future<void> togglePlayPause() async {
    if (!_active) return;
    if (_paused) {
      await play();
    } else {
      await pause();
    }
  }

  @override
  Future<void> play() async {
    if (!_active || _items.isEmpty) return;
    _pausedByInterruption = false;
    _errorNotice = null;
    _playing = true;
    _paused = false;
    _speakEpoch++;
    await _setAudioFocus(true);
    _setWakelock(true);
    _emitState();
    unawaited(_speakCurrent(_speakEpoch));
  }

  @override
  Future<void> pause() async {
    if (!_active) return;
    _speakEpoch++;
    _playing = true;
    _paused = true;
    await _engine.stop();
    await _setAudioFocus(false);
    _setWakelock(false);
    _emitState();
  }

  @override
  Future<void> stop({bool preserveError = false}) async {
    _speakEpoch++;
    _active = false;
    _playing = false;
    _paused = false;
    _advancing = false;
    _pausedByInterruption = false;
    _consecutiveFailures = 0;
    if (!preserveError) {
      _errorNotice = null;
    }
    _lastMediaSig = '';
    _lastStateSig = '';
    _items = const [];
    _index = 0;
    await _engine.stop();
    _engine.clearVoiceCache();
    await _setAudioFocus(false);
    _setWakelock(false);
    _emitState();
  }

  @override
  Future<void> skipToNext() async {
    if (!_active || _items.isEmpty) return;
    final nextIdx = findNextStepIndex(_items, _index);
    if (nextIdx != null) {
      _speakEpoch++;
      _index = nextIdx;
      if (_paused) {
        _emitState();
      } else {
        await _engine.stop();
        _emitState();
        unawaited(_speakCurrent(_speakEpoch));
      }
      return;
    }
    await _advanceToNextChapter();
  }

  @override
  Future<void> skipToPrevious() async {
    if (!_active || _items.isEmpty) return;
    final prevIdx = findPrevStepIndex(_items, _index);
    _speakEpoch++;
    _index = prevIdx;
    if (_paused) {
      _emitState();
    } else {
      await _engine.stop();
      _emitState();
      unawaited(_speakCurrent(_speakEpoch));
    }
  }

  @override
  Future<void> setSpeed(double speed) async {
    _rate = speed.clamp(0.5, 2.0);
    if (_active && _playing && !_paused) {
      _speakEpoch++;
      await _engine.stop();
      _emitState();
      unawaited(_speakCurrent(_speakEpoch));
    } else {
      _emitState();
    }
  }

  Future<void> updateSettings(Map<String, dynamic> args) async {
    var langsChanged = false;
    if (args['langIds'] is List) {
      final nextLangs = (args['langIds'] as List)
          .map((e) => e.toString())
          .where((e) => e.isNotEmpty)
          .toList();
      if (nextLangs.isNotEmpty && !listEquals(nextLangs, _langIds)) {
        _langIds = nextLangs;
        langsChanged = true;
      }
    }
    if (args['voices'] is Map) {
      final nextVoices = <String, String>{};
      (args['voices'] as Map).forEach((k, v) {
        if (k != null && v != null && v.toString().isNotEmpty) {
          nextVoices[k.toString()] = v.toString();
        }
      });
      _voices = nextVoices;
    }
    if (args['rate'] is num) {
      _rate = (args['rate'] as num).toDouble().clamp(0.5, 2.0);
    }
    if (args['pitch'] is num) {
      _pitch = (args['pitch'] as num).toDouble().clamp(0.0, 2.0);
    }
    if (args['volume'] is num) {
      _volume = (args['volume'] as num).toDouble().clamp(0.0, 1.0);
    }

    if (!_active) return;

    if (langsChanged && _dbDir.isNotEmpty && _items.isNotEmpty) {
      final cur = _items[_index.clamp(0, _items.length - 1)];
      final rebuilt = loadChapterTtsQueueFromDb(
        dbDir: _dbDir,
        bookCode: _bookCode,
        chapterIdx: _chapterIdx,
        langIds: _langIds,
        granularity: _granularity,
        startPindex: cur.pindex,
        startLine: cur.line,
      );
      if (rebuilt.isEmpty) {
        await stop();
        return;
      }
      _items = rebuilt;
      _index = 0;
    }

    if (_playing && !_paused) {
      _speakEpoch++;
      await _engine.stop();
      _emitState();
      unawaited(_speakCurrent(_speakEpoch));
    } else {
      _emitState();
    }
  }

  Future<void> _speakCurrent(int epoch) async {
    while (_active && _playing && !_paused && epoch == _speakEpoch) {
      if (_index < 0 || _index >= _items.length) {
        await _advanceToNextChapter();
        return;
      }
      final item = _items[_index];
      _emitState();
      final bcp47 = ttsLangIdToBcp47[item.langId] ?? 'en-US';
      final pinnedVoice = _voices[item.langId];
      void emitWord(int start, int end) {
        if (epoch != _speakEpoch || !_active || !_playing || _paused) return;
        if (!_wordProgressController.isClosed) {
          _wordProgressController.add({
            'start': start,
            'end': end,
          });
        }
      }

      var result = await _engine.speak(
        text: item.text,
        bcp47: bcp47,
        voiceUri: pinnedVoice,
        uiRate: _rate,
        pitch: _pitch,
        volume: _volume,
        onProgress: emitWord,
      );
      if (!result.completed || !_active || !_playing || _paused || epoch != _speakEpoch) {
        return;
      }

      final fastFail = !result.timedOut && item.text.length > 35 && result.elapsedMs < 200;
      if ((result.errored || fastFail) && pinnedVoice != null && pinnedVoice.isNotEmpty) {
        result = await _engine.speak(
          text: item.text,
          bcp47: bcp47,
          voiceUri: null,
          uiRate: _rate,
          pitch: _pitch,
          volume: _volume,
          onProgress: emitWord,
        );
        if (!result.completed || !_active || !_playing || _paused || epoch != _speakEpoch) {
          return;
        }
      }

      final stillBad =
          result.errored || (!result.timedOut && item.text.length > 35 && result.elapsedMs < 200);
      if (stillBad) {
        _consecutiveFailures++;
        if (_consecutiveFailures >= 3) {
          final label = ttsLangIdToLabel[item.langId] ?? item.langId;
          _errorNotice =
              'No usable $label TTS voice found on this device. Install a voice in system Text-to-Speech settings.';
          await stop(preserveError: true);
          return;
        }
      } else {
        _consecutiveFailures = 0;
      }

      if (_index + 1 < _items.length) {
        _index++;
      } else {
        await _advanceToNextChapter();
        return;
      }
    }
  }

  Future<void> _advanceToNextChapter() async {
    if (!_active || _dbDir.isEmpty) {
      await stop();
      return;
    }
    if (_chapterCount > 0 && _chapterIdx + 1 >= _chapterCount) {
      await stop();
      return;
    }

    _advancing = true;
    _emitState();

    final maxTries = _chapterCount > 0 ? (_chapterCount - _chapterIdx - 1) : 1;
    var nextChap = _chapterIdx + 1;
    List<TtsQueueItem> nextQueue = const [];
    for (var i = 0; i < maxTries; i++) {
      final candidate = loadChapterTtsQueueFromDb(
        dbDir: _dbDir,
        bookCode: _bookCode,
        chapterIdx: nextChap,
        langIds: _langIds,
        granularity: _granularity,
      );
      if (candidate.isNotEmpty) {
        nextQueue = candidate;
        break;
      }
      nextChap++;
    }

    _advancing = false;
    if (nextQueue.isEmpty || !_active) {
      await stop();
      return;
    }

    _chapterIdx = nextChap;
    _items = nextQueue;
    _index = 0;
    _emitState();
    if (_playing && !_paused) {
      _speakEpoch++;
      unawaited(_speakCurrent(_speakEpoch));
    }
  }

  void _setWakelock(bool enable) {
    try {
      if (enable) {
        unawaited(WakelockPlus.enable().catchError((_) {}));
      } else {
        unawaited(WakelockPlus.disable().catchError((_) {}));
      }
    } catch (_) {}
  }

  void _emitState() {
    final payload = currentStatePayload;
    if (!_stateController.isClosed) {
      _stateController.add(payload);
    }

    if (!_active) {
      if (_lastStateSig != 'stopped') {
        _lastStateSig = 'stopped';
        _lastMediaSig = '';
        queue.add(const []);
        mediaItem.add(null);
        playbackState.add(PlaybackState(
          controls: const [],
          playing: false,
          processingState: AudioProcessingState.completed,
        ));
      }
      return;
    }

    final item = (_items.isNotEmpty && _index >= 0 && _index < _items.length)
        ? _items[_index]
        : null;
    if (item != null) {
      final label = ttsLangIdToLabel[item.langId] ?? item.langId;
      final sentPart = item.line != null ? ' · S${item.line}' : '';
      final mediaId =
          '${_bookCode}_ch${_chapterIdx}_p${item.pindex}_l${item.line ?? 0}';
      final bookDisplay = _bookTitle.isNotEmpty ? _bookTitle : _bookCode;
      final chapterPart = _chapterCount > 0
          ? 'Ch ${_chapterIdx + 1}/$_chapterCount'
          : 'Ch ${_chapterIdx + 1}';
      final title = 'Para ${item.para}$sentPart · $label';
      final artist = '$bookDisplay — $chapterPart';
      final mediaSig = '$mediaId|$title|$artist|${_artworkUri ?? ''}';
      if (mediaSig != _lastMediaSig) {
        _lastMediaSig = mediaSig;
        final mi = MediaItem(
          id: mediaId,
          album: bookDisplay,
          title: title,
          artist: artist,
          artUri: _artworkUri,
        );
        queue.add([mi]);
        mediaItem.add(mi);
      }
    }

    final isPlayingNow = _playing && !_paused;
    final stateSig = '$isPlayingNow|$_paused|$_advancing|$_rate|$_index';
    if (stateSig != _lastStateSig) {
      _lastStateSig = stateSig;
      playbackState.add(PlaybackState(
        controls: [
          MediaControl.skipToPrevious,
          _paused ? MediaControl.play : MediaControl.pause,
          MediaControl.stop,
          MediaControl.skipToNext,
        ],
        systemActions: const {
          MediaAction.play,
          MediaAction.pause,
          MediaAction.stop,
          MediaAction.skipToNext,
          MediaAction.skipToPrevious,
        },
        androidCompactActionIndices: const [0, 1, 3],
        processingState: _advancing
            ? AudioProcessingState.loading
            : AudioProcessingState.ready,
        playing: isPlayingNow,
        speed: _rate,
        queueIndex: _index,
      ));
    }
  }

  Future<void> disposeService() async {
    await stop();
    await _interruptionSub?.cancel();
    await _noisySub?.cancel();
    await _stateController.close();
    await _wordProgressController.close();
    await _engine.dispose();
  }
}
