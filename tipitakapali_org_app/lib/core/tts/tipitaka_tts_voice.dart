const String appleSystemSiriVoiceId = '__apple_system_siri__';

class TtsVoiceInfo {
  final String uri;
  final String identifier;
  final String rawName;
  final String displayName;
  final String locale;
  final String quality;
  final bool localService;
  final bool isDefault;

  const TtsVoiceInfo({
    required this.uri,
    this.identifier = '',
    required this.rawName,
    required this.displayName,
    required this.locale,
    required this.quality,
    required this.localService,
    this.isDefault = false,
  });

  Map<String, dynamic> toBridgeMap() => {
        'voiceURI': uri,
        'identifier': identifier,
        'name': displayName,
        'lang': locale,
        'localService': localService,
        'quality': quality,
      };
}

String normalizeLocaleTag(String raw) =>
    raw.trim().replaceAll('_', '-').toLowerCase();

final RegExp _opaqueVoicePrefixRe = RegExp(
  r'^[a-z]{2,3}[-_][a-z0-9]{2,3}[-_]x[-_]',
  caseSensitive: false,
);
final RegExp _opaqueVoiceSuffixRe = RegExp(
  r'[-_](local|network)$',
  caseSensitive: false,
);

String formatVoiceDisplayName(
  String rawName, {
  String identifier = '',
  required bool localService,
}) {
  final trimmed = rawName.trim();
  if (trimmed.isEmpty) return trimmed;
  if (identifier == appleSystemSiriVoiceId) return trimmed;

  final lowerId = identifier.toLowerCase();
  if (lowerId.contains('siri') || lowerId.contains('gryphon-neural')) {
    var label = trimmed.toLowerCase().contains('siri')
        ? trimmed
        : 'Siri — $trimmed';
    final siriNaturalMatch = RegExp(
      r'\.siri\.natural\.([A-Za-z][A-Za-z0-9]+)$',
      caseSensitive: false,
    ).firstMatch(identifier);
    if (siriNaturalMatch != null) {
      final person = siriNaturalMatch.group(1)!;
      if (!label.toLowerCase().contains(person.toLowerCase())) {
        label = '$label ($person)';
      }
    } else if (lowerId.contains('_premium') &&
        !label.toLowerCase().contains('premium')) {
      label = '$label (Premium)';
    }
    return label;
  }

  final isOpaque = _opaqueVoicePrefixRe.hasMatch(trimmed) ||
      _opaqueVoiceSuffixRe.hasMatch(trimmed);
  if (!isOpaque) return trimmed;

  var cleaned = trimmed.replaceFirst(_opaqueVoicePrefixRe, '');
  cleaned = cleaned.replaceFirst(_opaqueVoiceSuffixRe, '');
  final tokens = cleaned
      .split(RegExp(r'[-_]+'))
      .where((t) => t.isNotEmpty)
      .map((t) => t.length == 1
          ? t.toUpperCase()
          : '${t[0].toUpperCase()}${t.substring(1).toLowerCase()}')
      .toList();
  final label = tokens.isEmpty ? trimmed : tokens.join(' ');
  return '$label (${localService ? 'Offline' : 'Online'})';
}

List<TtsVoiceInfo> parseSystemVoices(List<dynamic> rawVoices) {
  final out = <TtsVoiceInfo>[];
  for (final entry in rawVoices) {
    if (entry is! Map) continue;
    final rawName = (entry['name'] ?? '').toString().trim();
    final locale = (entry['locale'] ?? '').toString().trim();
    final identifier = (entry['identifier'] ?? '').toString().trim();
    if (rawName.isEmpty) continue;

    final features = (entry['features'] ?? '').toString().toLowerCase();
    if (features.contains('notinstalled')) continue;

    final netReq = entry['network_required'] == true ||
        entry['network_required']?.toString() == '1' ||
        entry['networkRequired'] == true ||
        rawName.toLowerCase().endsWith('-network');
    final localService = !netReq;
    final quality = (entry['quality'] ?? '').toString().trim().toLowerCase();
    final isDefault = entry['isDefault'] == true ||
        entry['isDefault']?.toString() == '1';
    final uri = identifier.isNotEmpty ? identifier : '$rawName::$locale';

    out.add(TtsVoiceInfo(
      uri: uri,
      identifier: identifier,
      rawName: rawName,
      displayName: formatVoiceDisplayName(
        rawName,
        identifier: identifier,
        localService: localService,
      ),
      locale: locale,
      quality: quality,
      localService: localService,
      isDefault: isDefault,
    ));
  }
  return out;
}

int scoreVoice(
  TtsVoiceInfo v, {
  required String targetBcp47,
  String? systemLocale,
}) {
  var score = 0;
  if (v.identifier == appleSystemSiriVoiceId || v.uri == appleSystemSiriVoiceId) {
    score += 2000;
  }
  final id = '${v.identifier} ${v.uri} ${v.rawName} ${v.displayName}'.toLowerCase();
  final q = v.quality.toLowerCase();

  if (id.contains('siri') || id.contains('gryphon-neural')) {
    score += 4000;
  }
  if (q.contains('premium') ||
      q.contains('very_high') ||
      q.contains('very high') ||
      id.contains('premium')) {
    score += 3000;
  } else if (id.contains('neural') || id.contains('natural')) {
    score += 1500;
  } else if (q.contains('enhanced') || q.contains('high') || id.contains('enhanced')) {
    score += 1000;
  }

  if (v.isDefault) score += 500;
  if (v.localService) score += 250;

  final vLoc = normalizeLocaleTag(v.locale);
  final tLoc = normalizeLocaleTag(targetBcp47);
  final sLoc = systemLocale != null ? normalizeLocaleTag(systemLocale) : '';
  if (vLoc.isNotEmpty && vLoc == tLoc) score += 200;
  if (sLoc.isNotEmpty && vLoc == sLoc) score += 100;

  if (id.contains('eloquence') ||
      id.contains('novelty') ||
      id.contains('whisper') ||
      id.contains('bubbles') ||
      id.contains('synthesis.voice')) {
    score -= 1500;
  } else if (id.contains('super-compact')) {
    score += 100;
  } else if (id.contains('compact') || q == 'low' || q == 'default') {
    score -= 300;
  }

  return score;
}

TtsVoiceInfo? pickBestVoiceForLocale(
  List<TtsVoiceInfo> voices,
  String targetBcp47, {
  String? systemLocale,
  bool excludeSystemSiri = false,
}) {
  if (voices.isEmpty) return null;
  final target = normalizeLocaleTag(targetBcp47);
  final prefix = target.split('-').first;

  final matching = voices.where((v) {
    if (excludeSystemSiri &&
        (v.identifier == appleSystemSiriVoiceId ||
            v.uri == appleSystemSiriVoiceId)) {
      return false;
    }
    final loc = normalizeLocaleTag(v.locale);
    return loc == target || (prefix.isNotEmpty && (loc == prefix || loc.startsWith('$prefix-')));
  }).toList();

  if (matching.isEmpty) return null;

  matching.sort(
    (a, b) => scoreVoice(b, targetBcp47: targetBcp47, systemLocale: systemLocale)
        .compareTo(scoreVoice(a, targetBcp47: targetBcp47, systemLocale: systemLocale)),
  );
  return matching.first;
}
