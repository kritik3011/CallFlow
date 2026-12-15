package com.callflow.companion

import android.content.Context
import androidx.security.crypto.EncryptedFile
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

data class QueuedRecordingItem(
    val queueId: String,
    val callRequestId: String,
    val originalFileName: String,
    val mimeType: String,
    val encryptedFilePath: String,
    val sha256: String,
    val durationSeconds: Int,
    val sampleRate: Int?,
    val codec: String,
    val consentObtained: Boolean,
    val consentMethod: String,
    val capabilityNote: String,
    val retries: Int = 0
)

/**
 * Local AES-256-GCM encrypted queue for reliable, integrity-checked audio recording uploads.
 */
object EncryptedRecordingQueue {

    private const val QUEUE_PREFS = "callflow_recording_queue_prefs"
    private const val KEY_QUEUE_JSON = "pending_queue"
    private val uploadExecutor = Executors.newSingleThreadExecutor()
    @Volatile
    private var isDraining = false

    private val httpClient = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .writeTimeout(120, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .build()

    private fun masterKey(context: Context): MasterKey {
        return MasterKey.Builder(context.applicationContext)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
    }

    private fun queuePrefs(context: Context) = EncryptedSharedPreferences.create(
        context.applicationContext,
        QUEUE_PREFS,
        masterKey(context),
        EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
        EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
    )

    private fun queueDir(context: Context): File {
        val dir = File(context.applicationContext.filesDir, "encrypted_recordings")
        if (!dir.exists()) dir.mkdirs()
        return dir
    }

    private fun loadItems(context: Context): MutableList<QueuedRecordingItem> {
        val raw = queuePrefs(context).getString(KEY_QUEUE_JSON, "[]") ?: "[]"
        val arr = runCatching { JSONArray(raw) }.getOrDefault(JSONArray())
        val out = mutableListOf<QueuedRecordingItem>()
        for (i in 0 until arr.length()) {
            val obj = arr.optJSONObject(i) ?: continue
            out.add(
                QueuedRecordingItem(
                    queueId = obj.optString("queueId"),
                    callRequestId = obj.optString("callRequestId"),
                    originalFileName = obj.optString("originalFileName"),
                    mimeType = obj.optString("mimeType", "audio/mp4"),
                    encryptedFilePath = obj.optString("encryptedFilePath"),
                    sha256 = obj.optString("sha256"),
                    durationSeconds = obj.optInt("durationSeconds", 0),
                    sampleRate = if (obj.has("sampleRate") && !obj.isNull("sampleRate")) obj.optInt("sampleRate") else null,
                    codec = obj.optString("codec", "AAC"),
                    consentObtained = obj.optBoolean("consentObtained", false),
                    consentMethod = obj.optString("consentMethod", "CONFIRMED"),
                    capabilityNote = obj.optString("capabilityNote", ""),
                    retries = obj.optInt("retries", 0)
                )
            )
        }
        return out
    }

    private fun saveItems(context: Context, items: List<QueuedRecordingItem>) {
        val arr = JSONArray()
        for (item in items) {
            arr.put(JSONObject().apply {
                put("queueId", item.queueId)
                put("callRequestId", item.callRequestId)
                put("originalFileName", item.originalFileName)
                put("mimeType", item.mimeType)
                put("encryptedFilePath", item.encryptedFilePath)
                put("sha256", item.sha256)
                put("durationSeconds", item.durationSeconds)
                if (item.sampleRate != null) put("sampleRate", item.sampleRate)
                put("codec", item.codec)
                put("consentObtained", item.consentObtained)
                put("consentMethod", item.consentMethod)
                put("capabilityNote", item.capabilityNote)
                put("retries", item.retries)
            })
        }
        queuePrefs(context).edit().putString(KEY_QUEUE_JSON, arr.toString()).apply()
    }

    @Synchronized
    fun pendingCount(context: Context): Int = loadItems(context).size

    @Synchronized
    fun enqueue(
        context: Context,
        callRequestId: String,
        located: LocatedOemRecording,
        consentObtained: Boolean,
        consentMethod: String,
        capabilityNote: String
    ): QueuedRecordingItem? {
        val existing = loadItems(context)
        if (existing.any { it.callRequestId == callRequestId }) {
            return existing.first { it.callRequestId == callRequestId }
        }

        val queueId = UUID.randomUUID().toString()
        val encFile = File(queueDir(context), "$queueId.enc")
        if (encFile.exists()) encFile.delete()

        val inputStream = located.openInputStream(context) ?: return null
        val digest = MessageDigest.getInstance("SHA-256")
        val encryptedFile = EncryptedFile.Builder(
            context.applicationContext,
            encFile,
            masterKey(context),
            EncryptedFile.FileEncryptionScheme.AES256_GCM_HKDF_4KB
        ).build()

        inputStream.use { input ->
            encryptedFile.openFileOutput().use { output ->
                val buf = ByteArray(16 * 1024)
                while (true) {
                    val read = input.read(buf)
                    if (read <= 0) break
                    digest.update(buf, 0, read)
                    output.write(buf, 0, read)
                }
            }
        }

        val sha256 = digest.digest().joinToString("") { "%02x".format(it) }
        val item = QueuedRecordingItem(
            queueId = queueId,
            callRequestId = callRequestId,
            originalFileName = located.displayName,
            mimeType = located.mimeType,
            encryptedFilePath = encFile.absolutePath,
            sha256 = sha256,
            durationSeconds = located.durationSeconds,
            sampleRate = located.sampleRate,
            codec = located.codec,
            consentObtained = consentObtained,
            consentMethod = consentMethod,
            capabilityNote = capabilityNote
        )

        existing.add(item)
        saveItems(context, existing)
        return item
    }

    fun drainAsync(context: Context, prefs: SecurePrefs, onComplete: ((Int) -> Unit)? = null) {
        if (isDraining || !prefs.isPaired()) return
        val serverUrl = prefs.serverUrl?.trimEnd('/') ?: return
        val deviceToken = prefs.deviceToken ?: return

        uploadExecutor.execute {
            if (isDraining) return@execute
            isDraining = true
            var uploadedCount = 0
            try {
                val items = synchronized(this) { loadItems(context) }
                val remaining = mutableListOf<QueuedRecordingItem>()

                for (item in items) {
                    val encFile = File(item.encryptedFilePath)
                    if (!encFile.exists()) continue

                    val decryptedBytes = runCatching {
                        val encryptedFile = EncryptedFile.Builder(
                            context.applicationContext,
                            encFile,
                            masterKey(context),
                            EncryptedFile.FileEncryptionScheme.AES256_GCM_HKDF_4KB
                        ).build()
                        val bos = ByteArrayOutputStream()
                        encryptedFile.openFileInput().use { input ->
                            val buf = ByteArray(16 * 1024)
                            while (true) {
                                val read = input.read(buf)
                                if (read <= 0) break
                                bos.write(buf, 0, read)
                            }
                        }
                        bos.toByteArray()
                    }.getOrNull()

                    if (decryptedBytes == null || decryptedBytes.isEmpty()) {
                        encFile.delete()
                        continue
                    }

                    val bodyBuilder = MultipartBody.Builder().setType(MultipartBody.FORM)
                        .addFormDataPart("callRequestId", item.callRequestId)
                        .addFormDataPart("duration", item.durationSeconds.toString())
                        .addFormDataPart("sha256", item.sha256)
                        .addFormDataPart("consentObtained", item.consentObtained.toString())
                        .addFormDataPart("consentMethod", item.consentMethod)
                        .addFormDataPart("codec", item.codec)
                        .addFormDataPart("channelInfo", "OEM_CALL_RECORDER")
                        .addFormDataPart("capabilityNote", item.capabilityNote)
                        .addFormDataPart(
                            "file",
                            item.originalFileName,
                            decryptedBytes.toRequestBody(item.mimeType.ifBlank { "audio/mp4" }.toMediaType())
                        )

                    if (item.sampleRate != null) {
                        bodyBuilder.addFormDataPart("sampleRate", item.sampleRate.toString())
                    }

                    val req = Request.Builder()
                        .url("$serverUrl/api/recordings/upload")
                        .addHeader("Authorization", "Bearer $deviceToken")
                        .post(bodyBuilder.build())
                        .build()

                    val success = runCatching {
                        httpClient.newCall(req).execute().use { resp ->
                            if (resp.code == 409) {
                                // Already uploaded cleanly before
                                return@use true
                            }
                            if (!resp.isSuccessful) {
                                return@use false
                            }
                            val respStr = resp.body?.string() ?: ""
                            val json = JSONObject(respStr)
                            val serverSha = json.optJSONObject("data")?.optString("sha256", "")
                            serverSha.equals(item.sha256, ignoreCase = true)
                        }
                    }.getOrDefault(false)

                    if (success) {
                        uploadedCount++
                        encFile.delete()
                    } else if (item.retries < 10) {
                        remaining.add(item.copy(retries = item.retries + 1))
                    } else {
                        encFile.delete()
                    }
                }

                synchronized(this) {
                    saveItems(context, remaining)
                }
            } finally {
                isDraining = false
                onComplete?.invoke(uploadedCount)
            }
        }
    }
}
