package com.callflow.companion

import android.Manifest
import android.content.ContentUris
import android.content.Context
import android.content.pm.PackageManager
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.io.File
import java.io.InputStream

data class RecordingCapability(
    val androidApi: Int,
    val manufacturer: String,
    val model: String,
    val hasMediaPermission: Boolean,
    val consentConfirmed: Boolean,
    val oemFoldersFound: List<String>,
    val mode: String,
    val note: String
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("androidApi", androidApi)
        put("manufacturer", manufacturer)
        put("model", model)
        put("hasMediaPermission", hasMediaPermission)
        put("consentConfirmed", consentConfirmed)
        put("oemFoldersCount", oemFoldersFound.size)
        put("mode", mode)
        put("note", note)
    }
}

data class LocatedOemRecording(
    val uri: Uri?,
    val file: File?,
    val displayName: String,
    val mimeType: String,
    val durationSeconds: Int,
    val sampleRate: Int?,
    val codec: String
) {
    fun openInputStream(context: Context): InputStream? {
        uri?.let { resolvedUri ->
            return runCatching { context.contentResolver.openInputStream(resolvedUri) }.getOrNull()
        }
        return file?.let { f -> runCatching { f.inputStream() }.getOrNull() }
    }
}

object CallRecordingHelper {

    private val AUDIO_EXTS = setOf("m4a", "aac", "mp3", "amr", "ogg", "opus", "wav", "3gp", "mp4")

    private val OEM_RELATIVE_DIRS = listOf(
        "Recordings/Call",
        "Recordings/Call recordings",
        "Recordings/Call Recordings",
        "Recordings/Voice Recorder",
        "Music/Recordings/Call Recordings",
        "MIUI/sound_recorder/call_rec",
        "Sounds/CallRecord",
        "AudioRecorder/Call",
        "Record/Call",
        "PhoneRecord",
        "Call",
        "CallRecord",
        "CallRecordings",
        "Recordings",
        "Recorder",
        "SoundRecorder"
    )

    private val CALL_PATH_HINTS = listOf(
        "call",
        "record",
        "phonerecord",
        "callrec",
        "soundrecorder",
        "voicerecorder",
        "miui/sound_recorder"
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

    private fun hasMediaStoreCallAudio(context: Context): Boolean {
        if (!hasAudioStoragePermission(context)) return false
        val projection = buildList {
            add(MediaStore.Audio.Media._ID)
            add(MediaStore.Audio.Media.DISPLAY_NAME)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                add(MediaStore.Audio.Media.RELATIVE_PATH)
            } else {
                @Suppress("DEPRECATION")
                add(MediaStore.Audio.Media.DATA)
            }
        }.toTypedArray()

        return runCatching {
            context.contentResolver.query(
                MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
                projection,
                null,
                null,
                "${MediaStore.Audio.Media.DATE_MODIFIED} DESC"
            )?.use { cursor ->
                val nameCol = cursor.getColumnIndex(MediaStore.Audio.Media.DISPLAY_NAME)
                val pathCol = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    cursor.getColumnIndex(MediaStore.Audio.Media.RELATIVE_PATH)
                } else {
                    @Suppress("DEPRECATION")
                    cursor.getColumnIndex(MediaStore.Audio.Media.DATA)
                }
                var checked = 0
                while (cursor.moveToNext() && checked < 60) {
                    checked++
                    val name = if (nameCol >= 0) cursor.getString(nameCol).orEmpty().lowercase() else ""
                    val rel = if (pathCol >= 0) cursor.getString(pathCol).orEmpty().lowercase() else ""
                    val combined = "$rel/$name"
                    if (CALL_PATH_HINTS.any { combined.contains(it) }) {
                        return@use true
                    }
                }
                false
            } ?: false
        }.getOrDefault(false)
    }

    fun detectCapability(context: Context): RecordingCapability {
        val permOk = hasAudioStoragePermission(context)
        val consentOk = getConsentEnabled(context)
        val oemDirs = if (permOk) getExistingOemDirs() else emptyList()
        val hasMediaStoreCall = if (permOk && oemDirs.isEmpty()) hasMediaStoreCallAudio(context) else false
        val androidRelease = Build.VERSION.RELEASE ?: Build.VERSION.SDK_INT.toString()

        val (mode, note) = when {
            !permOk -> "PERMISSION_REQUIRED" to
                "Grant Media Audio permission in CallFlow Companion to sync OEM call recordings."
            oemDirs.isNotEmpty() || hasMediaStoreCall -> "OEM_DIALER_SYNC" to
                if (oemDirs.isNotEmpty()) {
                    "Android $androidRelease restricts third-party VOICE_CALL capture; syncing OEM dialer recordings from ${oemDirs.first().name}."
                } else {
                    "Android $androidRelease restricts third-party VOICE_CALL capture; syncing OEM dialer recordings via MediaStore."
                }
            else -> "OS_RESTRICTED" to
                "Enable built-in Auto Call Recording in your Phone app (e.g. Phone → Settings → Record calls → Auto record calls) so CallFlow Companion can sync recordings automatically."
        }

        return RecordingCapability(
            androidApi = Build.VERSION.SDK_INT,
            manufacturer = Build.MANUFACTURER ?: "Unknown",
            model = Build.MODEL ?: "Device",
            hasMediaPermission = permOk,
            consentConfirmed = consentOk,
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

        val lastDigits = expectedPhone.filter { it.isDigit() }.takeLast(8)
        val windowStart = startedAtMs - 15_000L
        val windowEnd = maxOf(endedAtMs, System.currentTimeMillis()) + 45_000L

        // 1. Primary: Query Android MediaStore Audio (reliable under Scoped Storage on Android 11-15)
        findViaMediaStore(context, lastDigits, windowStart, windowEnd)?.let { return it }

        // 2. Fallback: Direct recursive scan (depth <= 2) of known OEM call recording folders
        val dirs = getExistingOemDirs()
        if (dirs.isEmpty()) return null

        val candidates = mutableListOf<File>()
        for (dir in dirs) {
            collectAudioFiles(dir, depth = 0, maxDepth = 2, out = candidates, windowStart = windowStart, windowEnd = windowEnd)
        }
        if (candidates.isEmpty()) return null

        val bestFile = candidates
            .sortedWith(
                compareByDescending<File> {
                    lastDigits.length >= 6 && it.name.filter { ch -> ch.isDigit() }.contains(lastDigits)
                }.thenByDescending {
                    it.absolutePath.lowercase().contains("call")
                }.thenByDescending { it.lastModified() }
            )
            .first()

        val meta = extractAudioMetaFromFile(bestFile)
        val fallbackDuration = ((endedAtMs - startedAtMs).coerceAtLeast(1000L) / 1000L).toInt()
        val duration = if (meta.durationSeconds > 0) meta.durationSeconds else fallbackDuration
        val ext = bestFile.extension.lowercase()

        return LocatedOemRecording(
            uri = null,
            file = bestFile,
            displayName = bestFile.name,
            mimeType = mimeFromExtension(ext),
            durationSeconds = duration,
            sampleRate = meta.sampleRate,
            codec = codecFromExtension(ext)
        )
    }

    private data class MediaStoreCandidate(
        val uri: Uri,
        val displayName: String,
        val relativeOrDataPath: String,
        val modifiedMs: Long,
        val durationSeconds: Int,
        val mimeType: String
    )

    private fun findViaMediaStore(
        context: Context,
        lastDigits: String,
        windowStartMs: Long,
        windowEndMs: Long
    ): LocatedOemRecording? {
        val projection = buildList {
            add(MediaStore.Audio.Media._ID)
            add(MediaStore.Audio.Media.DISPLAY_NAME)
            add(MediaStore.Audio.Media.DATE_MODIFIED)
            add(MediaStore.Audio.Media.DATE_ADDED)
            add(MediaStore.Audio.Media.SIZE)
            add(MediaStore.Audio.Media.DURATION)
            add(MediaStore.Audio.Media.MIME_TYPE)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                add(MediaStore.Audio.Media.RELATIVE_PATH)
                add(MediaStore.Audio.Media.IS_PENDING)
            } else {
                @Suppress("DEPRECATION")
                add(MediaStore.Audio.Media.DATA)
            }
        }.toTypedArray()

        val windowStartSec = (windowStartMs / 1000L) - 5L
        val windowEndSec = (windowEndMs / 1000L) + 5L

        val candidates = mutableListOf<MediaStoreCandidate>()
        runCatching {
            context.contentResolver.query(
                MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
                projection,
                "${MediaStore.Audio.Media.SIZE} >= ? AND (${MediaStore.Audio.Media.DATE_MODIFIED} BETWEEN ? AND ? OR ${MediaStore.Audio.Media.DATE_ADDED} BETWEEN ? AND ?)",
                arrayOf("1024", windowStartSec.toString(), windowEndSec.toString(), windowStartSec.toString(), windowEndSec.toString()),
                "${MediaStore.Audio.Media.DATE_MODIFIED} DESC"
            )?.use { cursor ->
                val idCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media._ID)
                val nameCol = cursor.getColumnIndex(MediaStore.Audio.Media.DISPLAY_NAME)
                val modCol = cursor.getColumnIndex(MediaStore.Audio.Media.DATE_MODIFIED)
                val addCol = cursor.getColumnIndex(MediaStore.Audio.Media.DATE_ADDED)
                val durCol = cursor.getColumnIndex(MediaStore.Audio.Media.DURATION)
                val mimeCol = cursor.getColumnIndex(MediaStore.Audio.Media.MIME_TYPE)
                val pendingCol = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    cursor.getColumnIndex(MediaStore.Audio.Media.IS_PENDING)
                } else {
                    -1
                }
                val pathCol = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    cursor.getColumnIndex(MediaStore.Audio.Media.RELATIVE_PATH)
                } else {
                    @Suppress("DEPRECATION")
                    cursor.getColumnIndex(MediaStore.Audio.Media.DATA)
                }

                while (cursor.moveToNext()) {
                    if (pendingCol >= 0 && cursor.getInt(pendingCol) != 0) continue

                    val id = cursor.getLong(idCol)
                    val displayName = if (nameCol >= 0) cursor.getString(nameCol).orEmpty() else "call-recording.m4a"
                    val relPath = if (pathCol >= 0) cursor.getString(pathCol).orEmpty() else ""
                    val combinedLower = "$relPath/$displayName".lowercase()
                    val digitsMatch = lastDigits.length >= 6 && displayName.filter { it.isDigit() }.contains(lastDigits)
                    val pathMatch = CALL_PATH_HINTS.any { combinedLower.contains(it) }
                    if (!digitsMatch && !pathMatch) continue

                    val ext = displayName.substringAfterLast('.', "").lowercase()
                    if (ext.isNotBlank() && ext !in AUDIO_EXTS) continue

                    val modSec = if (modCol >= 0) cursor.getLong(modCol) else 0L
                    val addSec = if (addCol >= 0) cursor.getLong(addCol) else 0L
                    val modifiedMs = maxOf(modSec, addSec) * 1000L
                    val durMs = if (durCol >= 0) cursor.getLong(durCol) else 0L
                    val rawMime = if (mimeCol >= 0) cursor.getString(mimeCol).orEmpty() else ""
                    val contentUri = ContentUris.withAppendedId(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, id)

                    candidates.add(
                        MediaStoreCandidate(
                            uri = contentUri,
                            displayName = displayName,
                            relativeOrDataPath = relPath,
                            modifiedMs = modifiedMs,
                            durationSeconds = (durMs / 1000L).toInt().coerceAtLeast(0),
                            mimeType = if (rawMime.startsWith("audio/")) rawMime else mimeFromExtension(ext)
                        )
                    )
                }
            }
        }

        if (candidates.isEmpty()) return null

        val best = candidates
            .sortedWith(
                compareByDescending<MediaStoreCandidate> {
                    lastDigits.length >= 6 && it.displayName.filter { ch -> ch.isDigit() }.contains(lastDigits)
                }.thenByDescending {
                    it.relativeOrDataPath.lowercase().contains("call")
                }.thenByDescending { it.modifiedMs }
            )
            .first()

        val meta = extractAudioMetaFromUri(context, best.uri)
        val fallbackDuration = ((windowEndMs - 45_000L - (windowStartMs + 15_000L)).coerceAtLeast(1000L) / 1000L).toInt()
        val duration = when {
            meta.durationSeconds > 0 -> meta.durationSeconds
            best.durationSeconds > 0 -> best.durationSeconds
            else -> fallbackDuration
        }
        val ext = best.displayName.substringAfterLast('.', "m4a").lowercase()

        return LocatedOemRecording(
            uri = best.uri,
            file = null,
            displayName = best.displayName,
            mimeType = best.mimeType,
            durationSeconds = duration,
            sampleRate = meta.sampleRate,
            codec = codecFromExtension(ext)
        )
    }

    private fun collectAudioFiles(
        dir: File,
        depth: Int,
        maxDepth: Int,
        out: MutableList<File>,
        windowStart: Long,
        windowEnd: Long
    ) {
        val entries = dir.listFiles() ?: return
        for (f in entries) {
            if (f.isDirectory && depth < maxDepth) {
                collectAudioFiles(f, depth + 1, maxDepth, out, windowStart, windowEnd)
                continue
            }
            if (!f.isFile) continue
            val ext = f.extension.lowercase()
            if (ext !in AUDIO_EXTS) continue
            if (f.length() < 1024L) continue
            val mtime = f.lastModified()
            if (mtime in windowStart..windowEnd) {
                out.add(f)
            }
        }
    }

    private fun mimeFromExtension(ext: String): String = when (ext) {
        "mp3" -> "audio/mpeg"
        "wav" -> "audio/wav"
        "ogg", "opus" -> "audio/ogg"
        "amr" -> "audio/amr"
        "3gp" -> "audio/3gpp"
        "aac" -> "audio/aac"
        else -> "audio/mp4"
    }

    private fun codecFromExtension(ext: String): String = when (ext) {
        "mp3" -> "MP3"
        "wav" -> "PCM_WAV"
        "ogg", "opus" -> "OGG"
        "amr" -> "AMR"
        else -> "AAC"
    }

    private data class AudioMeta(val durationSeconds: Int, val sampleRate: Int?)

    private fun extractAudioMetaFromFile(file: File): AudioMeta {
        val retriever = MediaMetadataRetriever()
        return try {
            retriever.setDataSource(file.absolutePath)
            readRetrieverMeta(retriever)
        } catch (_: Exception) {
            AudioMeta(durationSeconds = 0, sampleRate = null)
        } finally {
            runCatching { retriever.release() }
        }
    }

    private fun extractAudioMetaFromUri(context: Context, uri: Uri): AudioMeta {
        val retriever = MediaMetadataRetriever()
        return try {
            retriever.setDataSource(context, uri)
            readRetrieverMeta(retriever)
        } catch (_: Exception) {
            AudioMeta(durationSeconds = 0, sampleRate = null)
        } finally {
            runCatching { retriever.release() }
        }
    }

    private fun readRetrieverMeta(retriever: MediaMetadataRetriever): AudioMeta {
        val durMs = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
        val sr = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_SAMPLERATE)?.toIntOrNull()
        } else {
            null
        }
        return AudioMeta(
            durationSeconds = (durMs / 1000L).toInt().coerceAtLeast(0),
            sampleRate = sr
        )
    }
}
