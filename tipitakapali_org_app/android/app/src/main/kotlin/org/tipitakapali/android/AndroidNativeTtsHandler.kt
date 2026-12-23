package org.tipitakapali.android

import android.content.Context
import android.media.AudioAttributes
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import android.util.Log
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap

object AndroidNativeTtsHandler : MethodChannel.MethodCallHandler {
    private const val TAG = "TipitakaTts"
    private const val CHANNEL_NAME = "tipitakapali/android_tts"
    private const val GOOGLE_TTS_ENGINE = "com.google.android.tts"

    private val mainHandler = Handler(Looper.getMainLooper())
    private val utteranceSeqMap = ConcurrentHashMap<String, Int>()
    private val loggedFirstRange = ConcurrentHashMap.newKeySet<String>()
    private val pendingCalls = mutableListOf<Triple<MethodCall, MethodChannel.Result, Boolean>>()

    private var appContext: Context? = null
    private var channel: MethodChannel? = null
    private var tts: TextToSpeech? = null
    private var ready = false
    private var failed = false
    private var triedGoogleFallback = false

    fun attach(context: Context, messenger: BinaryMessenger) {
        appContext = context.applicationContext
        val ch = MethodChannel(messenger, CHANNEL_NAME)
        channel = ch
        ch.setMethodCallHandler(this)
        ensureEngineInitialized()
    }

    @Synchronized
    private fun ensureEngineInitialized() {
        if (ready || tts != null) return
        val ctx = appContext ?: return
        failed = false
        tts = TextToSpeech(ctx, { status ->
            onTtsInit(status)
        })
    }

    @Synchronized
    private fun onTtsInit(status: Int) {
        val engine = tts
        if (status == TextToSpeech.SUCCESS && engine != null) {
            try {
                engine.setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build()
                )
            } catch (_: Throwable) {
            }
            engine.setOnUtteranceProgressListener(progressListener)
            ready = true
            failed = false
            Log.i(TAG, "TTS initialized: engine=${engine.defaultEngine ?: "default"}")
            drainPendingCalls()
            return
        }

        if (!triedGoogleFallback) {
            triedGoogleFallback = true
            Log.w(TAG, "Default TTS init failed (status=$status), trying $GOOGLE_TTS_ENGINE")
            try {
                engine?.shutdown()
            } catch (_: Throwable) {
            }
            tts = null
            val ctx = appContext
            if (ctx != null) {
                tts = TextToSpeech(ctx, { fallbackStatus ->
                    onTtsInit(fallbackStatus)
                }, GOOGLE_TTS_ENGINE)
                return
            }
        }

        ready = false
        failed = true
        Log.e(TAG, "TTS init failed permanently (status=$status)")
        drainPendingCalls()
    }

    @Synchronized
    private fun drainPendingCalls() {
        if (pendingCalls.isEmpty()) return
        val copy = pendingCalls.toList()
        pendingCalls.clear()
        mainHandler.post {
            for ((call, result, retried) in copy) {
                handleReadyCall(call, result, alreadyRetried = retried)
            }
        }
    }

    private val progressListener = object : UtteranceProgressListener() {
        override fun onStart(utteranceId: String?) {}

        override fun onDone(utteranceId: String?) {
            val id = utteranceId ?: return
            loggedFirstRange.remove(id)
            val seq = utteranceSeqMap.remove(id) ?: return
            Log.i(TAG, "onDone seq=$seq")
            mainHandler.post {
                channel?.invokeMethod(
                    "onFinished",
                    mapOf("seq" to seq, "cancelled" to false, "errored" to false)
                )
            }
        }

        override fun onStop(utteranceId: String?, interrupted: Boolean) {
            val id = utteranceId ?: return
            loggedFirstRange.remove(id)
            val seq = utteranceSeqMap.remove(id) ?: return
            mainHandler.post {
                channel?.invokeMethod(
                    "onFinished",
                    mapOf("seq" to seq, "cancelled" to true, "errored" to false)
                )
            }
        }

        @Deprecated("Deprecated in Java")
        override fun onError(utteranceId: String?) {
            val id = utteranceId ?: return
            loggedFirstRange.remove(id)
            val seq = utteranceSeqMap.remove(id) ?: return
            Log.e(TAG, "onError seq=$seq code=-1")
            mainHandler.post {
                channel?.invokeMethod(
                    "onFinished",
                    mapOf("seq" to seq, "cancelled" to false, "errored" to true, "errorCode" to -1)
                )
            }
        }

        override fun onError(utteranceId: String?, errorCode: Int) {
            val id = utteranceId ?: return
            loggedFirstRange.remove(id)
            val seq = utteranceSeqMap.remove(id) ?: return
            Log.e(TAG, "onError seq=$seq code=$errorCode")
            mainHandler.post {
                channel?.invokeMethod(
                    "onFinished",
                    mapOf("seq" to seq, "cancelled" to false, "errored" to true, "errorCode" to errorCode)
                )
            }
        }

        override fun onRangeStart(utteranceId: String?, start: Int, end: Int, frame: Int) {
            val id = utteranceId ?: return
            val seq = utteranceSeqMap[id] ?: return
            if (loggedFirstRange.add(id)) {
                Log.i(TAG, "onRangeStart(first) seq=$seq start=$start end=$end")
            }
            mainHandler.post {
                channel?.invokeMethod(
                    "onProgress",
                    mapOf("seq" to seq, "start" to start, "end" to end)
                )
            }
        }
    }

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        synchronized(this) {
            if (!ready && !failed) {
                ensureEngineInitialized()
                pendingCalls.add(Triple(call, result, false))
                return
            }
        }
        handleReadyCall(call, result, alreadyRetried = false)
    }

    private fun handleReadyCall(call: MethodCall, result: MethodChannel.Result, alreadyRetried: Boolean) {
        val engine = tts
        if (failed || engine == null) {
            when (call.method) {
                "listVoices" -> result.success(emptyList<Map<String, Any>>())
                "speak" -> result.success(mapOf("ok" to false, "engine" to "", "langStatus" to -1))
                "stop" -> result.success(true)
                else -> result.notImplemented()
            }
            return
        }

        when (call.method) {
            "listVoices" -> {
                val out = mutableListOf<Map<String, Any>>()
                try {
                    val defaultName = try {
                        engine.defaultVoice?.name
                    } catch (_: Throwable) {
                        null
                    }
                    val voices = try {
                        engine.voices ?: emptySet()
                    } catch (_: Throwable) {
                        emptySet()
                    }
                    for (v in voices) {
                        val features = try {
                            v.features ?: emptySet()
                        } catch (_: Throwable) {
                            emptySet()
                        }
                        if (features.contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED)) {
                            continue
                        }
                        val quality = when (v.quality) {
                            Voice.QUALITY_VERY_HIGH -> "very_high"
                            Voice.QUALITY_HIGH -> "high"
                            Voice.QUALITY_NORMAL -> "normal"
                            Voice.QUALITY_LOW, Voice.QUALITY_VERY_LOW -> "low"
                            else -> "normal"
                        }
                        out.add(
                            mapOf(
                                "name" to v.name,
                                "locale" to v.locale.toLanguageTag(),
                                "quality" to quality,
                                "network_required" to if (v.isNetworkConnectionRequired) "1" else "0",
                                "features" to features.joinToString("\t"),
                                "isDefault" to if (v.name == defaultName) "1" else "0",
                            )
                        )
                    }
                } catch (_: Throwable) {
                }
                Log.i(TAG, "listVoices count=${out.size}")
                result.success(out)
            }

            "speak" -> {
                val text = (call.argument<String>("text") ?: "").trim()
                if (text.isEmpty()) {
                    result.success(mapOf("ok" to false, "engine" to (engine.defaultEngine ?: ""), "langStatus" to -1))
                    return
                }
                val bcp47 = call.argument<String>("bcp47") ?: "en-US"
                val voiceName = call.argument<String>("voiceName")
                val voiceLocale = call.argument<String>("voiceLocale")
                val rate = (call.argument<Number>("rate")?.toFloat() ?: 1.0f).coerceIn(0.5f, 2.0f)
                val pitch = (call.argument<Number>("pitch")?.toFloat() ?: 1.0f).coerceIn(0.5f, 2.0f)
                val volume = (call.argument<Number>("volume")?.toFloat() ?: 1.0f).coerceIn(0.0f, 1.0f)
                val seq = call.argument<Number>("seq")?.toInt() ?: 0

                try {
                    engine.setSpeechRate(rate)
                    engine.setPitch(pitch)
                } catch (_: Throwable) {
                }

                val targetLocale = Locale.forLanguageTag(bcp47)
                val bareCode = bcp47.split('-', '_').firstOrNull()?.takeIf { it.isNotEmpty() } ?: "en"
                val bareLocale = Locale(bareCode)

                var langStatus = TextToSpeech.LANG_AVAILABLE
                var voiceApplied = false
                if (!voiceName.isNullOrBlank()) {
                    try {
                        val voices = engine.voices ?: emptySet()
                        val match = voices.firstOrNull { v ->
                            v.name == voiceName &&
                                (voiceLocale.isNullOrBlank() || v.locale.toLanguageTag().equals(voiceLocale, ignoreCase = true))
                        } ?: voices.firstOrNull { it.name == voiceName }
                        if (match != null) {
                            voiceApplied = engine.setVoice(match) == TextToSpeech.SUCCESS
                        }
                    } catch (_: Throwable) {
                        voiceApplied = false
                    }
                }
                if (!voiceApplied) {
                    langStatus = applyLanguage(engine, targetLocale, bareLocale)
                }

                val params = Bundle().apply {
                    putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, volume)
                }
                val utteranceId = "tp_$seq"
                utteranceSeqMap[utteranceId] = seq

                val res = try {
                    engine.speak(text, TextToSpeech.QUEUE_FLUSH, params, utteranceId)
                } catch (_: Throwable) {
                    TextToSpeech.ERROR
                }
                if (res != TextToSpeech.SUCCESS) {
                    utteranceSeqMap.remove(utteranceId)
                    if (!alreadyRetried) {
                        Log.w(TAG, "speak failed (res=$res), re-initializing TTS Binder and retrying once")
                        synchronized(this) {
                            try {
                                engine.shutdown()
                            } catch (_: Throwable) {
                            }
                            tts = null
                            ready = false
                            failed = false
                            triedGoogleFallback = false
                            pendingCalls.add(Triple(call, result, true))
                            ensureEngineInitialized()
                        }
                        return
                    }
                }
                Log.i(TAG, "speak seq=$seq bcp47=$bcp47 langStatus=$langStatus res=$res")
                result.success(
                    mapOf(
                        "ok" to (res == TextToSpeech.SUCCESS),
                        "engine" to (engine.defaultEngine ?: ""),
                        "langStatus" to langStatus,
                    )
                )
            }

            "stop" -> {
                utteranceSeqMap.clear()
                loggedFirstRange.clear()
                try {
                    engine.stop()
                } catch (_: Throwable) {
                }
                result.success(true)
            }

            else -> result.notImplemented()
        }
    }

    private fun applyLanguage(engine: TextToSpeech, full: Locale, bare: Locale): Int {
        return try {
            val res = engine.setLanguage(full)
            if (res >= TextToSpeech.LANG_AVAILABLE) {
                return res
            }
            val bareRes = engine.setLanguage(bare)
            if (bareRes >= TextToSpeech.LANG_AVAILABLE) {
                return bareRes
            }
            val installed = (engine.voices ?: emptySet())
                .filter { v ->
                    val features = try {
                        v.features ?: emptySet()
                    } catch (_: Throwable) {
                        emptySet()
                    }
                    !features.contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED) &&
                        v.locale.language.equals(bare.language, ignoreCase = true)
                }
                .sortedWith(
                    compareByDescending<Voice> { !it.isNetworkConnectionRequired }
                        .thenByDescending { it.quality }
                )
            val best = installed.firstOrNull()
            if (best != null && engine.setVoice(best) == TextToSpeech.SUCCESS) {
                TextToSpeech.LANG_AVAILABLE
            } else {
                bareRes
            }
        } catch (_: Throwable) {
            TextToSpeech.LANG_NOT_SUPPORTED
        }
    }
}
