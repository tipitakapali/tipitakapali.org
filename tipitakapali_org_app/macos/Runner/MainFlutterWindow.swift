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

private final class MacAppleTtsHandler: NSObject, AVSpeechSynthesizerDelegate {
  private let channel: FlutterMethodChannel
  private let synthesizer = AVSpeechSynthesizer()
  private var utteranceSeqMap: [ObjectIdentifier: Int] = [:]

  init(channel: FlutterMethodChannel) {
    self.channel = channel
    super.init()
    self.synthesizer.delegate = self
    channel.setMethodCallHandler { [weak self] call, result in
      self?.handle(call, result: result)
    }
  }

  private func handle(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
    switch call.method {
    case "listVoices":
      let voices: [[String: String]] = AVSpeechSynthesisVoice.speechVoices().map { v in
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
      }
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
      let uiRate = (args["rate"] as? NSNumber)?.floatValue ?? 1.0
      let pitch = (args["pitch"] as? NSNumber)?.floatValue ?? 1.0
      let volume = (args["volume"] as? NSNumber)?.floatValue ?? 1.0
      let seq = (args["seq"] as? NSNumber)?.intValue ?? 0

      if synthesizer.isSpeaking {
        synthesizer.stopSpeaking(at: .immediate)
      }

      let utterance = AVSpeechUtterance(string: text)
      if let id = identifier, !id.isEmpty,
         let exactVoice = AVSpeechSynthesisVoice(identifier: id) {
        utterance.voice = exactVoice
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

      utteranceSeqMap[ObjectIdentifier(utterance)] = seq
      synthesizer.speak(utterance)
      result(true)

    case "stop":
      if synthesizer.isSpeaking {
        synthesizer.stopSpeaking(at: .immediate)
      }
      result(true)

    default:
      result(FlutterMethodNotImplemented)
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
