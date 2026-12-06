package com.callflow.companion

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.provider.CallLog
import androidx.core.content.ContextCompat
import java.time.Instant

data class SyncedCallRecord(
    val externalCallId: String,
    val phoneNumber: String,
    val direction: String,
    val status: String,
    val startedAtIso: String,
    val endedAtIso: String,
    val durationSeconds: Int
)

object CallLogSyncHelper {

    fun hasCallLogPermission(context: Context): Boolean {
        return ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.READ_CALL_LOG
        ) == PackageManager.PERMISSION_GRANTED
    }

    fun hasPhoneStatePermission(context: Context): Boolean {
        return ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.READ_PHONE_STATE
        ) == PackageManager.PERMISSION_GRANTED
    }

    private fun last10Digits(phone: String): String {
        val digits = phone.filter { it.isDigit() }
        return if (digits.length >= 10) digits.takeLast(10) else digits
    }

    /**
     * Reads the latest matching system CallLog entry after a call finishes.
     * Requires explicit user-granted READ_CALL_LOG permission. Returns null if permission is not granted.
     */
    fun findRecentCallEntry(
        context: Context,
        expectedPhone: String,
        sinceEpochMs: Long
    ): SyncedCallRecord? {
        if (!hasCallLogPermission(context)) return null

        val targetLast10 = last10Digits(expectedPhone)
        val projection = arrayOf(
            CallLog.Calls._ID,
            CallLog.Calls.NUMBER,
            CallLog.Calls.TYPE,
            CallLog.Calls.DATE,
            CallLog.Calls.DURATION
        )

        val selection = "${CallLog.Calls.DATE} >= ?"
        val selectionArgs = arrayOf((sinceEpochMs - 10_000L).toString())

        context.contentResolver.query(
            CallLog.Calls.CONTENT_URI,
            projection,
            selection,
            selectionArgs,
            "${CallLog.Calls.DATE} DESC"
        )?.use { cursor ->
            val idIdx = cursor.getColumnIndex(CallLog.Calls._ID)
            val numIdx = cursor.getColumnIndex(CallLog.Calls.NUMBER)
            val typeIdx = cursor.getColumnIndex(CallLog.Calls.TYPE)
            val dateIdx = cursor.getColumnIndex(CallLog.Calls.DATE)
            val durIdx = cursor.getColumnIndex(CallLog.Calls.DURATION)

            var inspected = 0
            while (cursor.moveToNext() && inspected < 10) {
                inspected++
                val num = cursor.getString(numIdx) ?: ""
                if (targetLast10.isNotEmpty() && last10Digits(num) != targetLast10) {
                    continue
                }
                val id = cursor.getString(idIdx) ?: ""
                val callType = cursor.getInt(typeIdx)
                val startedMs = cursor.getLong(dateIdx)
                val durationSec = cursor.getInt(durIdx).coerceAtLeast(0)

                val direction = when (callType) {
                    CallLog.Calls.INCOMING_TYPE,
                    CallLog.Calls.MISSED_TYPE,
                    CallLog.Calls.REJECTED_TYPE -> "INCOMING"
                    else -> "OUTGOING"
                }

                val status = when {
                    callType == CallLog.Calls.MISSED_TYPE -> "MISSED"
                    callType == CallLog.Calls.REJECTED_TYPE -> "REJECTED"
                    durationSec > 0 -> "COMPLETED"
                    else -> "MISSED"
                }

                return SyncedCallRecord(
                    externalCallId = id,
                    phoneNumber = num.ifBlank { expectedPhone },
                    direction = direction,
                    status = status,
                    startedAtIso = Instant.ofEpochMilli(startedMs).toString(),
                    endedAtIso = Instant.ofEpochMilli(startedMs + durationSec * 1000L).toString(),
                    durationSeconds = durationSec
                )
            }
        }
        return null
    }
}
