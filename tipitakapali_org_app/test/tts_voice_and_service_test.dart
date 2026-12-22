import 'package:flutter_test/flutter_test.dart';
import 'package:tipitakapali_app/core/tts/tipitaka_tts_voice.dart';

void main() {
  group('parseSystemVoices & formatVoiceDisplayName', () {
    test('filters notInstalled voices and formats opaque Android IDs', () {
      final voices = parseSystemVoices([
        {
          'name': 'en-us-x-iob-network',
          'locale': 'en-US',
          'network_required': '1',
          'quality': 'high',
        },
        {
          'name': 'vi-vn-x-gft-local',
          'locale': 'vi-VN',
          'network_required': '0',
          'quality': 'normal',
        },
        {
          'name': 'en-us-x-sfg-local',
          'locale': 'en-US',
          'features': 'notInstalled',
        },
        {
          'name': 'Samantha',
          'locale': 'en-US',
          'quality': 'enhanced',
        },
      ]);

      expect(voices.length, 3);
      expect(voices[0].displayName, 'Iob (Online)');
      expect(voices[0].localService, isFalse);
      expect(voices[1].displayName, 'Gft (Offline)');
      expect(voices[1].localService, isTrue);
      expect(voices[2].displayName, 'Samantha');
      expect(voices[2].localService, isTrue);
    });
  });

  group('pickBestVoiceForLocale', () {
    test('prefers Siri / Premium / Enhanced over Compact & Eloquence', () {
      final voices = [
        const TtsVoiceInfo(
          uri: 'com.apple.eloquence.en-US.Eddy::en-US',
          rawName: 'Eddy',
          displayName: 'Eddy',
          locale: 'en-US',
          quality: 'default',
          localService: true,
        ),
        const TtsVoiceInfo(
          uri: 'com.apple.ttsbundle.Samantha-compact::en-US',
          rawName: 'Samantha',
          displayName: 'Samantha',
          locale: 'en-US',
          quality: 'compact',
          localService: true,
        ),
        const TtsVoiceInfo(
          uri: 'com.apple.voice.enhanced.en-US.Samantha::en-US',
          rawName: 'Samantha (Enhanced)',
          displayName: 'Samantha (Enhanced)',
          locale: 'en-US',
          quality: 'enhanced',
          localService: true,
        ),
        const TtsVoiceInfo(
          uri: 'com.apple.voice.premium.en-US.Zoe::en-US',
          rawName: 'Zoe (Premium)',
          displayName: 'Zoe (Premium)',
          locale: 'en-US',
          quality: 'premium',
          localService: true,
        ),
      ];

      final best = pickBestVoiceForLocale(voices, 'en-US');
      expect(best?.uri, 'com.apple.voice.premium.en-US.Zoe::en-US');
    });

    test('prefers local over network when quality is equal', () {
      final voices = [
        const TtsVoiceInfo(
          uri: 'en-us-x-iob-network::en-US',
          rawName: 'en-us-x-iob-network',
          displayName: 'Iob (Online)',
          locale: 'en-US',
          quality: 'high',
          localService: false,
        ),
        const TtsVoiceInfo(
          uri: 'en-us-x-iob-local::en-US',
          rawName: 'en-us-x-iob-local',
          displayName: 'Iob (Offline)',
          locale: 'en-US',
          quality: 'high',
          localService: true,
        ),
      ];

      final best = pickBestVoiceForLocale(voices, 'en-US');
      expect(best?.uri, 'en-us-x-iob-local::en-US');
    });
  });
}
