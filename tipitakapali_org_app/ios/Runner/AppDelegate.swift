import AVFoundation
import Flutter
import UIKit

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  private var appleTts: AppleTtsHandler?

  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)
    let channel = FlutterMethodChannel(
      name: "tipitakapali/apple_tts",
      binaryMessenger: engineBridge.applicationRegistrar.messenger()
    )
    appleTts = AppleTtsHandler(channel: channel)
  }
}

private final class AppleTtsHandler: NSObject, AVSpeechSynthesizerDelegate {
  private static let systemSiriId = "__apple_system_siri__"

  private let channel: FlutterMethodChannel
  private let synthesizer = AVSpeechSynthesizer()
  private var utteranceSeqMap: [ObjectIdentifier: Int] = [:]
  private var audioSessionConfigured = false

  private var spokenTextView: UITextView?
  private var activeSpokenSeq: Int?
  private var spokenCompletionTimer: Timer?
  private var spokenWordTimer: Timer?

  private struct ActiveSpokenContext {
    let seq: Int
    let text: String
    let bcp47: String
    let fallbackIdentifier: String?
    let uiRate: Float
    let pitch: Float
    let volume: Float
  }

  private var lastUtteranceUsedSpokenContent = false
  private var spokenEndedAt: Date?
  private var pendingAvSeq: Int?
  private var pendingAvSpeakWorkItem: DispatchWorkItem?
  private var activeSpokenContext: ActiveSpokenContext?
  private var backgroundObserver: NSObjectProtocol?

  init(channel: FlutterMethodChannel) {
    self.channel = channel
    super.init()
    self.synthesizer.delegate = self
    self.backgroundObserver = NotificationCenter.default.addObserver(
      forName: UIApplication.didEnterBackgroundNotification,
      object: nil,
      queue: .main
    ) { [weak self] _ in
      self?.handoffSpokenContentToBackgroundAv()
    }
    channel.setMethodCallHandler { [weak self] call, result in
      self?.handle(call, result: result)
    }
  }

  deinit {
    if let observer = backgroundObserver {
      NotificationCenter.default.removeObserver(observer)
    }
  }

  private func handoffSpokenContentToBackgroundAv() {
    guard let seq = activeSpokenSeq, let ctx = activeSpokenContext, ctx.seq == seq else {
      return
    }
    stopSystemSpokenContent(emitCancel: false)
    lastUtteranceUsedSpokenContent = false
    ensureAudioSession(forceReactivate: true)

    let utterance = AVSpeechUtterance(string: ctx.text)
    if let fbId = ctx.fallbackIdentifier, !fbId.isEmpty,
       let fbVoice = AVSpeechSynthesisVoice(identifier: fbId)
         ?? AVSpeechSynthesisVoice.speechVoices().first(where: { $0.identifier == fbId }) {
      utterance.voice = fbVoice
    } else {
      utterance.voice = AVSpeechSynthesisVoice(language: ctx.bcp47)
    }

    let scaledRate = ctx.uiRate * AVSpeechUtteranceDefaultSpeechRate
    utterance.rate = min(
      AVSpeechUtteranceMaximumSpeechRate,
      max(AVSpeechUtteranceMinimumSpeechRate, scaledRate)
    )
    utterance.pitchMultiplier = min(2.0, max(0.5, ctx.pitch))
    utterance.volume = min(1.0, max(0.0, ctx.volume))

    utteranceSeqMap[ObjectIdentifier(utterance)] = seq
    synthesizer.speak(utterance)
  }

  private func ensureAudioSession(forceReactivate: Bool = false) {
    guard !audioSessionConfigured || forceReactivate else { return }
    audioSessionConfigured = true
    let session = AVAudioSession.sharedInstance()
    try? session.setCategory(.playback, mode: .spokenAudio, options: [])
    try? session.setActive(true)
  }

  private func cancelPendingAvSpeak(emitCancel: Bool) {
    pendingAvSpeakWorkItem?.cancel()
    pendingAvSpeakWorkItem = nil
    let prevSeq = pendingAvSeq
    pendingAvSeq = nil
    if emitCancel, let seq = prevSeq {
      channel.invokeMethod("onFinished", arguments: ["seq": seq, "cancelled": true])
    }
  }

  private func topViewController(base: UIViewController? = nil) -> UIViewController? {
    let root: UIViewController?
    if let base = base {
      root = base
    } else {
      let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
      let activeScene = scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
      let window = activeScene?.windows.first { $0.isKeyWindow } ?? activeScene?.windows.first
      root = window?.rootViewController
    }
    if let nav = root as? UINavigationController {
      return topViewController(base: nav.visibleViewController)
    }
    if let tab = root as? UITabBarController {
      return topViewController(base: tab.selectedViewController)
    }
    if let presented = root?.presentedViewController {
      return topViewController(base: presented)
    }
    return root
  }

  private func startSystemSpokenContent(_ text: String) -> Bool {
    guard UIApplication.shared.applicationState == .active,
          let topVC = topViewController() else {
      return false
    }

    let tv: UITextView
    if let existing = spokenTextView {
      tv = existing
    } else {
      let created = UITextView(frame: CGRect(x: -500, y: -500, width: 10, height: 10))
      created.isEditable = false
      created.isSelectable = true
      created.isScrollEnabled = false
      created.isUserInteractionEnabled = false
      created.isAccessibilityElement = true
      created.inputView = UIView()
      created.alpha = 0.01
      spokenTextView = created
      tv = created
    }

    if tv.superview == nil || tv.window == nil {
      topVC.view.addSubview(tv)
    }

    tv.text = text
    tv.selectedRange = NSRange(location: 0, length: (text as NSString).length)

    let speakSelectorNames = [
      "_accessibilitySpeak:",
      "_accessibilitySpeakSelection:",
      "accessibilitySpeakSelection:",
      "startSpeaking:",
    ]
    for name in speakSelectorNames {
      let sel = NSSelectorFromString(name)
      if tv.responds(to: sel) {
        tv.perform(sel, with: nil)
        return true
      }
    }
    return false
  }

  private func stopSystemSpokenContent(emitCancel: Bool, forceHardStop: Bool = false) {
    spokenCompletionTimer?.invalidate()
    spokenCompletionTimer = nil
    spokenWordTimer?.invalidate()
    spokenWordTimer = nil
    let prevSeq = activeSpokenSeq
    activeSpokenSeq = nil
    activeSpokenContext = nil

    if let seq = prevSeq {
      spokenEndedAt = Date()
      if let tv = spokenTextView {
        let stopSelectorNames = [
          "_accessibilityStopSpeaking:",
          "stopSpeaking:",
          "_accessibilityPauseSpeaking:",
        ]
        for name in stopSelectorNames {
          let sel = NSSelectorFromString(name)
          if tv.responds(to: sel) {
            tv.perform(sel, with: nil)
            break
          }
        }
      }
      if emitCancel {
        channel.invokeMethod("onFinished", arguments: ["seq": seq, "cancelled": true])
      }
    } else if forceHardStop, let tv = spokenTextView {
      let hardStopSelectorNames = [
        "_accessibilityStopSpeaking:",
        "stopSpeaking:",
      ]
      for name in hardStopSelectorNames {
        let sel = NSSelectorFromString(name)
        if tv.responds(to: sel) {
          tv.perform(sel, with: nil)
          break
        }
      }
    }
  }

  private func estimateSpokenSpeechDuration(text: String, bcp47: String) -> TimeInterval {
    let langPrefix = bcp47.split(separator: "-").first?.lowercased() ?? "en"
    let nonWsChars = text.unicodeScalars.filter { !CharacterSet.whitespacesAndNewlines.contains($0) }.count
    let words = text.split { $0.isWhitespace || $0.isPunctuation }.count

    let base: Double
    if ["zh", "ja", "ko"].contains(langPrefix) {
      base = Double(max(1, nonWsChars)) / 4.8
    } else if ["th", "lo", "my", "km"].contains(langPrefix) {
      base = Double(max(1, nonWsChars)) / 10.5
    } else if langPrefix == "vi" {
      base = max(Double(max(1, words)) / 4.1, Double(max(1, nonWsChars)) / 16.5)
    } else {
      base = max(Double(max(1, words)) / 3.15, Double(max(1, nonWsChars)) / 17.0)
    }

    var commaSemiCount = 0
    var sentenceEndCount = 0
    for ch in text {
      if ch == "," || ch == ";" || ch == ":" || ch == "–" || ch == "—" || ch == "，" || ch == "、" {
        commaSemiCount += 1
      } else if ch == "." || ch == "!" || ch == "?" || ch == "。" || ch == "！" || ch == "？" {
        sentenceEndCount += 1
      }
    }
    let pauseBonus = 0.16 * Double(commaSemiCount) + 0.24 * Double(max(0, sentenceEndCount - 1))
    return min(115.0, max(0.55, base + pauseBonus))
  }

  private func spokenSyllableWeight(for word: String) -> Double {
    let vowels: Set<Character> = Set("aeiouyāīūăĕĭŏŭàáâãäåèéêëìíîïòóôõöùúûüýỳỵỷỹđAEIOUYĀĪŪÀÁÂÃÄÅÈÉÊËÌÍÎÏÒÓÔÕÖÙÚÛÜÝỲỴỶỸ")
    var latinCount = 0
    var vowelClusters = 0
    var inVowel = false
    for ch in word {
      if ch.isASCII || vowels.contains(ch) {
        latinCount += 1
        let isV = vowels.contains(ch)
        if isV && !inVowel {
          vowelClusters += 1
        }
        inVowel = isV
      }
    }
    if latinCount > 0 {
      let syllables = max(1, vowelClusters)
      return max(1.25, Double(syllables) * 1.15 + Double(word.count) * 0.22)
    }
    return max(1.25, Double(word.count) * 0.65)
  }

  private func extractSpokenWordTokens(from text: String) -> [(start: Int, end: Int, weight: Double)] {
    let nsText = text as NSString
    let totalLen = nsText.length
    guard totalLen > 0 else { return [] }

    var rawRanges: [NSRange] = []
    nsText.enumerateSubstrings(
      in: NSRange(location: 0, length: totalLen),
      options: .byWords
    ) { _, substringRange, _, _ in
      if substringRange.length > 0 {
        rawRanges.append(substringRange)
      }
    }

    var tokens: [(start: Int, end: Int, weight: Double)] = []
    tokens.reserveCapacity(rawRanges.count)

    for i in 0..<rawRanges.count {
      let r = rawRanges[i]
      let gapStart = r.location + r.length
      let gapEnd = (i + 1 < rawRanges.count) ? rawRanges[i + 1].location : totalLen
      var pauseWeight = 0.0
      if gapEnd > gapStart {
        let gap = nsText.substring(with: NSRange(location: gapStart, length: gapEnd - gapStart))
        for ch in gap {
          if ch == "," || ch == ";" || ch == ":" || ch == "–" || ch == "—" || ch == "，" || ch == "、" {
            pauseWeight += 2.2
          } else if ch == "." || ch == "!" || ch == "?" || ch == "。" || ch == "！" || ch == "？" {
            pauseWeight += 3.2
          }
        }
      }
      let wordStr = nsText.substring(with: r)
      let w = spokenSyllableWeight(for: wordStr) + pauseWeight
      tokens.append((start: r.location, end: r.location + r.length, weight: w))
    }
    return tokens
  }

  private func scheduleSpokenWordHighlights(text: String, seq: Int, speechDuration: TimeInterval) {
    spokenWordTimer?.invalidate()
    spokenWordTimer = nil

    let tokens = extractSpokenWordTokens(from: text)
    guard !tokens.isEmpty else { return }

    let startupDelay = min(0.10, speechDuration * 0.08)
    let activeSpan = max(0.30, speechDuration - startupDelay)
    let totalWeight = max(1.0, tokens.reduce(0.0) { $0 + $1.weight })

    var offsets: [TimeInterval] = []
    offsets.reserveCapacity(tokens.count)
    var acc = 0.0
    for token in tokens {
      offsets.append(startupDelay + (acc / totalWeight) * activeSpan)
      acc += token.weight
    }

    let startDate = Date()

    func scheduleStep(_ idx: Int) {
      guard self.activeSpokenSeq == seq, idx < tokens.count else { return }
      let targetOffset = offsets[idx]
      let delay = max(0.01, targetOffset - Date().timeIntervalSince(startDate))
      self.spokenWordTimer = Timer.scheduledTimer(withTimeInterval: delay, repeats: false) { [weak self] _ in
        guard let self = self, self.activeSpokenSeq == seq else { return }
        let t = tokens[idx]
        self.channel.invokeMethod("onProgress", arguments: [
          "seq": seq,
          "start": t.start,
          "end": t.end,
        ])
        scheduleStep(idx + 1)
      }
    }

    scheduleStep(0)
  }

  private func handle(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
    switch call.method {
    case "listVoices":
      var voices: [[String: String]] = [[
        "identifier": Self.systemSiriId,
        "name": "Siri — System Voice (Foreground only)",
        "locale": "auto",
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
        var gender = "unspecified"
        if #available(iOS 16.0, *) {
          switch v.gender {
          case .male:
            gender = "male"
          case .female:
            gender = "female"
          default:
            gender = "unspecified"
          }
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

      DispatchQueue.main.async { [weak self] in
        guard let self = self else {
          result(false)
          return
        }

        self.cancelPendingAvSpeak(emitCancel: false)
        if self.synthesizer.isSpeaking {
          self.synthesizer.stopSpeaking(at: .immediate)
        }
        self.stopSystemSpokenContent(emitCancel: false)

        let shouldTrySpokenContent =
          (useSystemSiri || forceSystemSiri || identifier == Self.systemSiriId) &&
          UIApplication.shared.applicationState == .active

        if shouldTrySpokenContent && self.startSystemSpokenContent(text) {
          self.lastUtteranceUsedSpokenContent = true
          self.activeSpokenSeq = seq
          self.activeSpokenContext = ActiveSpokenContext(
            seq: seq,
            text: text,
            bcp47: bcp47,
            fallbackIdentifier: fallbackIdentifier,
            uiRate: uiRate,
            pitch: pitch,
            volume: volume
          )
          let speechDuration = self.estimateSpokenSpeechDuration(text: text, bcp47: bcp47)
          let completionDuration = min(120.0, max(0.9, speechDuration + 0.55))
          self.spokenCompletionTimer = Timer.scheduledTimer(withTimeInterval: completionDuration, repeats: false) { [weak self] _ in
            guard let self = self, self.activeSpokenSeq == seq else { return }
            self.spokenEndedAt = Date()
            self.spokenWordTimer?.invalidate()
            self.spokenWordTimer = nil
            self.activeSpokenSeq = nil
            self.activeSpokenContext = nil
            self.spokenCompletionTimer = nil
            self.channel.invokeMethod("onFinished", arguments: ["seq": seq, "cancelled": false])
          }
          self.scheduleSpokenWordHighlights(text: text, seq: seq, speechDuration: speechDuration)
          result(true)
          return
        }

        let utterance = AVSpeechUtterance(string: text)
        if let id = identifier, !id.isEmpty, id != Self.systemSiriId,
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

        if self.lastUtteranceUsedSpokenContent {
          self.lastUtteranceUsedSpokenContent = false
          self.stopSystemSpokenContent(emitCancel: false, forceHardStop: true)
          let settleWindow: TimeInterval = 1.05
          let elapsed = self.spokenEndedAt.map { Date().timeIntervalSince($0) } ?? 0.0
          let delay = max(0.0, settleWindow - elapsed)
          if delay > 0.02 {
            self.pendingAvSeq = seq
            let workItem = DispatchWorkItem { [weak self] in
              guard let self = self, self.pendingAvSeq == seq else { return }
              self.pendingAvSeq = nil
              self.pendingAvSpeakWorkItem = nil
              self.ensureAudioSession(forceReactivate: true)
              self.utteranceSeqMap[ObjectIdentifier(utterance)] = seq
              self.synthesizer.speak(utterance)
            }
            self.pendingAvSpeakWorkItem = workItem
            DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: workItem)
            result(true)
            return
          }
        }

        self.ensureAudioSession(forceReactivate: false)
        self.utteranceSeqMap[ObjectIdentifier(utterance)] = seq
        self.synthesizer.speak(utterance)
        result(true)
      }

    case "stop":
      DispatchQueue.main.async { [weak self] in
        guard let self = self else {
          result(true)
          return
        }
        self.cancelPendingAvSpeak(emitCancel: true)
        self.stopSystemSpokenContent(emitCancel: true)
        if self.synthesizer.isSpeaking {
          self.synthesizer.stopSpeaking(at: .immediate)
        }
        result(true)
      }

    default:
      result(FlutterMethodNotImplemented)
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
