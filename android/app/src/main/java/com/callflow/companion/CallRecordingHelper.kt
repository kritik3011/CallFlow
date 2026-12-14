package com.callflow.companion

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.MediaMetadataRetriever
import android.os.Build
import android.os.Environment
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.io.File

data class RecordingCapability(
    val androidApi: Int,
    val manufacturer: String,
    val model: String,
    val hasMediaPermission: Boolean,
    val oemFoldersFound: List<String>,
    val mode: String,
    val note: String
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("androidApi", androidApi)
        put("manufacturer", manufacturer)
        put("model", model)
        put("hasMediaPermission", hasMediaPermission)
        put("oemFoldersCount", oemFoldersFound.size)
        put("mode", mode)
        put("note", note)
    }
}

data class LocatedOemRecording(
    val file: File,
    val durationSeconds: Int,
    val sampleRate: Int?,
    val codec: String
)

object CallRecordingHelper {

    private val AUDIO_EXTS = setOf("m4a", "aac", "mp3", "amr", "ogg", "wav", "3gp", "mp4")

    private val OEM_RELATIVE_DIRS = listOf(
        "Recordings/Call",
        "Recordings/Call recordings",
        "Recordings",
        "MIUI/sound_recorder/call_rec",
        "Sounds/CallRecord",
        "AudioRecorder/Call",
        "PhoneRecord",
        "Call",
        "Recorder"
    )

    fun hasAudioStoragePermission(context: Context): Boolean {
        val perm = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            Manifest.permission.READ_MEDIA_AUDIO
        } else {
            Manifest.permission.READ_EXTERNAL_STORAGE
        }
        return ContextCompat.checkSelfPermission(context, perm) == PackageManager.PERMISSION_GRANTED
    }

    fun getConsentEnabled(context: Context): Boolean {
        return context.getSharedPreferences(CallFlowService.UI_PREFS, Context.MODE_PRIVATE)
            .getBoolean("recordingConsentConfirmed", false)
    }

    fun setConsentEnabled(context: Context, enabled: Boolean) {
        context.getSharedPreferences(CallFlowService.UI_PREFS, Context.MODE_PRIVATE).edit()
            .putBoolean("recordingConsentConfirmed", enabled)
            .apply()
    }

    @Suppress("DEPRECATION")
    private fun getExistingOemDirs(): List<File> {
        val root = runCatching { Environment.getExternalStorageDirectory() }.getOrNull() ?: return emptyList()
        return OEM_RELATIVE_DIRS
            .map { File(root, it) }
            .filter { it.exists() && it.isDirectory }
    }

    fun detectCapability(context: Context): RecordingCapability {
        val permOk = hasAudioStoragePermission(context)
        val oemDirs = if (permOk) getExistingOemDirs() else emptyList()
        val androidRelease = Build.VERSION.RELEASE ?: Build.VERSION.SDK_INT.toString()

        val (mode, note) = when {
            !permOk -> "PERMISSION_REQUIRED" to
                "Grant Audio/Storage permission so CallFlow can sync OEM dialer call recordings when available."
            oemDirs.isNotEmpty() -> "OEM_DIALER_SYNC" to
                "Android $androidRelease restricts direct third-party VOICE_CALL capture; syncing verified OEM dialer recordings from ${oemDirs.first().name}."
            else -> "OS_RESTRICTED" to
                "Android $androidRelease restricts third-party two-sided cellular recording; enable your phone dialer's built-in Call Recording if supported by your region/OEM."
        }

        return RecordingCapability(
            androidApi = Build.VERSION.SDK_INT,
            manufacturer = Build.MANUFACTURER ?: "Unknown",
            model = Build.MODEL ?: "Device",
            hasMediaPermission = permOk,
            oemFoldersFound = oemDirs.map { it.name },
            mode = mode,
            note = note
        )
    }

    fun findRecentOemRecording(
        context: Context,
        expectedPhone: String,
        startedAtMs: Long,
        endedAtMs: Long
    ): LocatedOemRecording? {
        if (!hasAudioStoragePermission(context)) return null
        val dirs = getExistingOemDirs()
        if (dirs.isEmpty()) return null

        val lastDigits = expectedPhone.filter { it.isDigit() }.takeLast(8)
        val windowStart = startedAtMs - 10_000L
        val windowEnd = endedAtMs + 30_000L

        val candidates = mutableListOf<File>()
        for (dir in dirs) {
            val files = dir.listFiles() ?: continue
            for (f in files) {
                if (!f.isFile) continue
                val ext = f.extension.lowercase()
                if (ext !in AUDIO_EXTS) continue
                // Reject empty or corrupted sub-1KB files
                if (f.length() < 1024L) continue
                val mtime = f.lastModified()
                if (mtime in windowStart..windowEnd) {
                    candidates.add(f)
                }
            }
        }

        if (candidates.isEmpty()) return null

        val bestFile = candidates
            .sortedWith(
                compareByDescending<File> {
                    lastDigits.length >= 6 && it.name.filter { ch -> ch.isDigit() }.contains(lastDigits)
                }.thenByDescending { it.lastModified() }
            )
            .first()

        val meta = extractAudioMeta(bestFile)
        val fallbackDuration = ((endedAtMs - startedAtMs).coerceAtLeast(1000L) / 1000L).toInt()
        val duration = if (meta.durationSeconds > 0) meta.durationSeconds else fallbackDuration

        return LocatedOemRecording(
            file = bestFile,
            durationSeconds = duration,
            sampleRate = meta.sampleRate,
            codec = when (bestFile.extension.lowercase()) {
                "mp3" -> "MP3"
                "wav" -> "PCM_WAV"
                "ogg" -> "OGG"
                "amr" -> "AMR"
                else -> "AAC"
            }
        )
    }

    private data class AudioMeta(val durationSeconds: Int, val sampleRate: Int?)

    private fun extractAudioMeta(file: File): AudioMeta {
        val retriever = MediaMetadataRetriever()
        return try {
            retriever.setDataSource(file.absolutePath)
            val durMs = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
            val sr = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_SAMPLERATE)?.toIntOrNull()
            } else {
                null
            }
            AudioMeta(
                durationSeconds = (durMs / 1000L).toInt().coerceAtLeast(0),
                sampleRate = sr
            )
        } catch (_: Exception) {
            AudioMeta(durationSeconds = 0, sampleRate = null)
        } finally {
            runCatching { retriever.release() }
        }
    }
}
