import AVFoundation
import Cocoa
import FlutterMacOS

class MainFlutterWindow: NSWindow {
  private var appleTts: MacAppleTtsHandler?

  override func awakeFromNib() {
    let flutterViewController = FlutterViewController()
    let windowFrame = self.frame
    self.contentViewController = flutterViewController
    self.title = "Tipitaka Pali CST"
    self.setFrame(windowFrame, display: true)

    RegisterGeneratedPlugins(registry: flutterViewController)

    let channel = FlutterMethodChannel(
      name: "tipitakapali/apple_tts",
      binaryMessenger: flutterViewController.engine.binaryMessenger
    )
    appleTts = MacAppleTtsHandler(channel: channel)

    super.awakeFromNib()
  }
}

private final class MacAppleTtsHandler: NSObject, AVSpeechSynthesizerDelegate, NSSpeechSynthesizerDelegate, @unchecked Sendable {
  private static let systemSiriId = "__apple_system_siri__"

  private let channel: FlutterMethodChannel
  private let avSynthesizer = AVSpeechSynthesizer()
  // Pristine NSSpeechSynthesizer with no setVoice call follows the user's
  // macOS System Voice (neural Siri Voice 1..5 in Accessibility → Spoken Content).
  private let systemSynthesizer = NSSpeechSynthesizer()

  private var utteranceSeqMap: [ObjectIdentifier: Int] = [:]
  private var activeSystemSeq: Int?
  private var systemStartedAt: Date?
  private var systemWatchdog: Timer?
  private var baseSystemRate: Float?

  init(channel: FlutterMethodChannel) {
    self.channel = channel
    super.init()
    self.avSynthesizer.delegate = self
    self.systemSynthesizer.delegate = self
    channel.setMethodCallHandler { [weak self] call, result in
      self?.handle(call, result: result)
    }
  }

  private func defaultSystemVoiceInfo() -> (name: String, locale: String) {
    let attrs = NSSpeechSynthesizer.attributes(forVoice: NSSpeechSynthesizer.defaultVoice)
    let name = ((attrs[.name] as? String) ?? "System Voice").trimmingCharacters(in: .whitespacesAndNewlines)
    let rawLocale = ((attrs[.localeIdentifier] as? String) ?? "en-US").trimmingCharacters(in: .whitespacesAndNewlines)
    let normalizedLocale = rawLocale.replacingOccurrences(of: "_", with: "-")
    return (name.isEmpty ? "System Voice" : name, normalizedLocale.isEmpty ? "en-US" : normalizedLocale)
  }

  private func primaryLanguageSubtag(_ bcp47: String) -> String {
    bcp47.trimmingCharacters(in: .whitespacesAndNewlines)
      .replacingOccurrences(of: "_", with: "-")
      .split(separator: "-")
      .first?
      .lowercased() ?? ""
  }

  private func finishSystemUtterance(expectedSeq: Int?, cancelled: Bool) {
    guard let seq = expectedSeq, seq == activeSystemSeq else { return }
    activeSystemSeq = nil
    systemStartedAt = nil
    systemWatchdog?.invalidate()
    systemWatchdog = nil
    channel.invokeMethod("onFinished", arguments: ["seq": seq, "cancelled": cancelled])
  }

  private func armSystemWatchdog(seq: Int) {
    systemWatchdog?.invalidate()
    var quietTicks = 0
    systemWatchdog = Timer.scheduledTimer(withTimeInterval: 0.3, repeats: true) { [weak self] timer in
      guard let self = self, self.activeSystemSeq == seq else {
        timer.invalidate()
        return
      }
      if let started = self.systemStartedAt, Date().timeIntervalSince(started) < 0.45 {
        return
      }
      if self.systemSynthesizer.isSpeaking {
        quietTicks = 0
        return
      }
      quietTicks += 1
      if quietTicks >= 2 {
        self.finishSystemUtterance(expectedSeq: seq, cancelled: false)
      }
    }
  }

  private func handle(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
    switch call.method {
    case "listVoices":
      let sysInfo = defaultSystemVoiceInfo()
      let sysLabel = sysInfo.name.lowercased().contains("siri")
        ? "\(sysInfo.name) (System)"
        : "Siri — \(sysInfo.name) (System)"
      var voices: [[String: String]] = [[
        "identifier": Self.systemSiriId,
        "name": sysLabel,
        "locale": sysInfo.locale,
        "quality": "premium",
        "gender": "unspecified",
        "isDefault": "1",
      ]]

      voices.append(contentsOf: AVSpeechSynthesisVoice.speechVoices().map { v in
        let quality: String
        switch v.quality {
        case .premium:
          quality = "premium"
        case .enhanced:
          quality = "enhanced"
        default:
          quality = "default"
        }
        let gender: String
        switch v.gender {
        case .male:
          gender = "male"
        case .female:
          gender = "female"
        default:
          gender = "unspecified"
        }
        return [
          "identifier": v.identifier,
          "name": v.name,
          "locale": v.language,
          "quality": quality,
          "gender": gender,
        ]
      })
      result(voices)

    case "speak":
      guard let args = call.arguments as? [String: Any],
            let text = args["text"] as? String,
            !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
        result(false)
        return
      }
      let bcp47 = (args["bcp47"] as? String) ?? "en-US"
      let identifier = args["identifier"] as? String
      let fallbackIdentifier = args["fallbackIdentifier"] as? String
      let useSystemSiri = (args["useSystemSiri"] as? Bool) ?? false
      let forceSystemSiri = (args["forceSystemSiri"] as? Bool) ?? false
      let uiRate = (args["rate"] as? NSNumber)?.floatValue ?? 1.0
      let pitch = (args["pitch"] as? NSNumber)?.floatValue ?? 1.0
      let volume = (args["volume"] as? NSNumber)?.floatValue ?? 1.0
      let seq = (args["seq"] as? NSNumber)?.intValue ?? 0

      let sysInfo = defaultSystemVoiceInfo()
      let shouldUseSystemSiri: Bool
      if forceSystemSiri || identifier == Self.systemSiriId {
        shouldUseSystemSiri = true
      } else if useSystemSiri {
        let reqLang = primaryLanguageSubtag(bcp47)
        let sysLang = primaryLanguageSubtag(sysInfo.locale)
        shouldUseSystemSiri = sysLang.isEmpty || reqLang == sysLang
      } else {
        shouldUseSystemSiri = false
      }

      DispatchQueue.main.async { [weak self] in
        guard let self = self else {
          result(false)
          return
        }

        self.systemWatchdog?.invalidate()
        self.systemWatchdog = nil
        self.activeSystemSeq = nil
        self.systemStartedAt = nil
        if self.systemSynthesizer.isSpeaking {
          self.systemSynthesizer.stopSpeaking()
        }
        if self.avSynthesizer.isSpeaking {
          self.avSynthesizer.stopSpeaking(at: .immediate)
        }

        if shouldUseSystemSiri {
          if self.baseSystemRate == nil {
            let initialRate = self.systemSynthesizer.rate
            self.baseSystemRate = initialRate > 0 ? initialRate : 180.0
          }
          let base = self.baseSystemRate ?? 180.0
          self.systemSynthesizer.rate = max(60.0, min(600.0, base * uiRate))
          self.systemSynthesizer.volume = min(1.0, max(0.0, volume))
          self.activeSystemSeq = seq
          self.systemStartedAt = Date()

          let started = self.systemSynthesizer.startSpeaking(text)
          if started {
            self.armSystemWatchdog(seq: seq)
          } else {
            self.activeSystemSeq = nil
            self.systemStartedAt = nil
          }
          result(started)
          return
        }

        let utterance = AVSpeechUtterance(string: text)
        if let id = identifier, !id.isEmpty,
           let exactVoice = AVSpeechSynthesisVoice(identifier: id)
             ?? AVSpeechSynthesisVoice.speechVoices().first(where: { $0.identifier == id }) {
          utterance.voice = exactVoice
        } else if let fbId = fallbackIdentifier, !fbId.isEmpty,
                  let fbVoice = AVSpeechSynthesisVoice(identifier: fbId)
                    ?? AVSpeechSynthesisVoice.speechVoices().first(where: { $0.identifier == fbId }) {
          utterance.voice = fbVoice
        } else {
          utterance.voice = AVSpeechSynthesisVoice(language: bcp47)
        }

        let scaledRate = uiRate * AVSpeechUtteranceDefaultSpeechRate
        utterance.rate = min(
          AVSpeechUtteranceMaximumSpeechRate,
          max(AVSpeechUtteranceMinimumSpeechRate, scaledRate)
        )
        utterance.pitchMultiplier = min(2.0, max(0.5, pitch))
        utterance.volume = min(1.0, max(0.0, volume))

        self.utteranceSeqMap[ObjectIdentifier(utterance)] = seq
        self.avSynthesizer.speak(utterance)
        result(true)
      }

    case "stop":
      DispatchQueue.main.async { [weak self] in
        guard let self = self else {
          result(true)
          return
        }
        self.systemWatchdog?.invalidate()
        self.systemWatchdog = nil
        if let prevSeq = self.activeSystemSeq {
          self.activeSystemSeq = nil
          self.systemStartedAt = nil
          if self.systemSynthesizer.isSpeaking {
            self.systemSynthesizer.stopSpeaking()
          }
          self.channel.invokeMethod("onFinished", arguments: ["seq": prevSeq, "cancelled": true])
        } else if self.systemSynthesizer.isSpeaking {
          self.systemSynthesizer.stopSpeaking()
        }
        if self.avSynthesizer.isSpeaking {
          self.avSynthesizer.stopSpeaking(at: .immediate)
        }
        result(true)
      }

    default:
      result(FlutterMethodNotImplemented)
    }
  }

  func speechSynthesizer(
    _ sender: NSSpeechSynthesizer,
    willSpeakWord characterRange: NSRange,
    of string: String
  ) {
    guard let seq = activeSystemSeq, characterRange.location != NSNotFound else { return }
    let start = characterRange.location
    let end = characterRange.location + characterRange.length
    let args: [String: Any] = [
      "seq": seq,
      "start": start,
      "end": end,
    ]
    if Thread.isMainThread {
      channel.invokeMethod("onProgress", arguments: args)
    } else {
      DispatchQueue.main.async { [weak self] in
        self?.channel.invokeMethod("onProgress", arguments: args)
      }
    }
  }

  func speechSynthesizer(_ sender: NSSpeechSynthesizer, didFinishSpeaking finishedSpeaking: Bool) {
    DispatchQueue.main.async { [weak self] in
      guard let self = self else { return }
      self.finishSystemUtterance(expectedSeq: self.activeSystemSeq, cancelled: !finishedSpeaking)
    }
  }

  func speechSynthesizer(
    _ synthesizer: AVSpeechSynthesizer,
    willSpeakRangeOfSpeechString characterRange: NSRange,
    utterance: AVSpeechUtterance
  ) {
    let key = ObjectIdentifier(utterance)
    guard let seq = utteranceSeqMap[key], characterRange.location != NSNotFound else { return }
    let start = characterRange.location
    let end = characterRange.location + characterRange.length
    let args: [String: Any] = [
      "seq": seq,
      "start": start,
      "end": end,
    ]
    if Thread.isMainThread {
      channel.invokeMethod("onProgress", arguments: args)
    } else {
      DispatchQueue.main.async { [weak self] in
        self?.channel.invokeMethod("onProgress", arguments: args)
      }
    }
  }

  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
    let key = ObjectIdentifier(utterance)
    let seq = utteranceSeqMap.removeValue(forKey: key) ?? 0
    DispatchQueue.main.async { [weak self] in
      self?.channel.invokeMethod("onFinished", arguments: ["seq": seq, "cancelled": false])
    }
  }

  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
    let key = ObjectIdentifier(utterance)
    let seq = utteranceSeqMap.removeValue(forKey: key) ?? 0
    DispatchQueue.main.async { [weak self] in
      self?.channel.invokeMethod("onFinished", arguments: ["seq": seq, "cancelled": true])
    }
  }
}
