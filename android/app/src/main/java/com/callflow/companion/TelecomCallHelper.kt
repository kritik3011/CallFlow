package com.callflow.companion

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.telecom.PhoneAccountHandle
import android.telecom.TelecomManager
import android.telephony.TelephonyManager
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject

data class SimAccountInfo(
    val slot: Int,
    val label: String,
    val carrier: String?
)

data class PlaceCallResult(
    val started: Boolean,
    val method: String,
    val reason: String? = null
)

object TelecomCallHelper {

    @SuppressLint("MissingPermission")
    fun isDeviceInCall(context: Context): Boolean {
        val tm = context.getSystemService(Context.TELECOM_SERVICE) as? TelecomManager
        val hasPhoneState = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.READ_PHONE_STATE
        ) == PackageManager.PERMISSION_GRANTED

        if (tm != null && hasPhoneState) {
            val telecomBusy = runCatching { tm.isInCall }.getOrDefault(false)
            if (telecomBusy) return true
        }

        val telephony = context.getSystemService(Context.TELEPHONY_SERVICE) as? TelephonyManager
        if (telephony != null && hasPhoneState) {
            @Suppress("DEPRECATION")
            val state = runCatching { telephony.callState }.getOrDefault(TelephonyManager.CALL_STATE_IDLE)
            if (state != TelephonyManager.CALL_STATE_IDLE) return true
        }

        return false
    }

    @SuppressLint("MissingPermission")
    fun getCallCapableAccounts(context: Context): List<PhoneAccountHandle> {
        val hasPhoneState = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.READ_PHONE_STATE
        ) == PackageManager.PERMISSION_GRANTED
        if (!hasPhoneState) return emptyList()

        val tm = context.getSystemService(Context.TELECOM_SERVICE) as? TelecomManager ?: return emptyList()
        return runCatching { tm.callCapablePhoneAccounts }.getOrDefault(emptyList())
    }

    @SuppressLint("MissingPermission")
    fun getSimAccounts(context: Context): List<SimAccountInfo> {
        val tm = context.getSystemService(Context.TELECOM_SERVICE) as? TelecomManager ?: return emptyList()
        val handles = getCallCapableAccounts(context)
        return handles.mapIndexed { idx, handle ->
            val account = runCatching { tm.getPhoneAccount(handle) }.getOrNull()
            val label = account?.label?.toString()?.takeIf { it.isNotBlank() } ?: "SIM ${idx + 1}"
            val shortDesc = account?.shortDescription?.toString()?.takeIf { it.isNotBlank() && it != label }
            SimAccountInfo(
                slot = idx,
                label = "SIM ${idx + 1}",
                carrier = shortDesc ?: label
            )
        }
    }

    fun getSimAccountsJson(context: Context): JSONArray {
        val arr = JSONArray()
        for (sim in getSimAccounts(context)) {
            arr.put(
                JSONObject().apply {
                    put("slot", sim.slot)
                    put("label", sim.label)
                    if (!sim.carrier.isNullOrBlank()) {
                        put("carrier", sim.carrier)
                    }
                }
            )
        }
        return arr
    }

    @SuppressLint("MissingPermission")
    fun placeSimCall(
        context: Context,
        phoneNumber: String,
        simSlot: Int? = null,
        useDirectCall: Boolean = true,
        newTask: Boolean = true
    ): PlaceCallResult {
        val cleaned = phoneNumber.trim().replace(Regex("[^0-9+*#]"), "")
        val targetPhone = if (cleaned.isNotBlank()) cleaned else phoneNumber.trim()
        if (targetPhone.isBlank()) {
            return PlaceCallResult(started = false, method = "INVALID_NUMBER", reason = "EMPTY_PHONE")
        }

        val uri = Uri.fromParts("tel", targetPhone, null)
        val hasCallPhone = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.CALL_PHONE
        ) == PackageManager.PERMISSION_GRANTED

        if (useDirectCall && hasCallPhone) {
            if (isDeviceInCall(context)) {
                return PlaceCallResult(started = false, method = "TELECOM_GUARD", reason = "BUSY_IN_CALL")
            }

            val tm = context.getSystemService(Context.TELECOM_SERVICE) as? TelecomManager
            val handles = getCallCapableAccounts(context)
            val selectedHandle = if (simSlot != null && simSlot in handles.indices) handles[simSlot] else null

            // Primary: Android TelecomManager.placeCall API (official SIM network call placement)
            if (tm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                val extras = Bundle().apply {
                    if (selectedHandle != null) {
                        putParcelable(TelecomManager.EXTRA_PHONE_ACCOUNT_HANDLE, selectedHandle)
                    }
                }
                val placed = runCatching {
                    tm.placeCall(uri, extras)
                    true
                }.getOrDefault(false)

                if (placed) {
                    return PlaceCallResult(started = true, method = "TELECOM_PLACE_CALL")
                }
            }

            // Secondary: ACTION_CALL Intent with optional PhoneAccountHandle extra
            val callIntent = Intent(Intent.ACTION_CALL, uri).apply {
                if (selectedHandle != null) {
                    putExtra(TelecomManager.EXTRA_PHONE_ACCOUNT_HANDLE, selectedHandle)
                }
                if (newTask) {
                    addFlags(
                        Intent.FLAG_ACTIVITY_NEW_TASK or
                            Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or
                            Intent.FLAG_ACTIVITY_CLEAR_TOP
                    )
                }
            }
            val startedIntent = runCatching {
                context.startActivity(callIntent)
                true
            }.getOrDefault(false)

            if (startedIntent) {
                return PlaceCallResult(started = true, method = "ACTION_CALL_INTENT")
            }
        }

        // Fallback: Pre-filled native dialer (ACTION_DIAL)
        val dialIntent = Intent(Intent.ACTION_DIAL, uri).apply {
            if (newTask) {
                addFlags(
                    Intent.FLAG_ACTIVITY_NEW_TASK or
                        Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or
                        Intent.FLAG_ACTIVITY_CLEAR_TOP
                )
            }
        }
        val openedDialer = runCatching {
            context.startActivity(dialIntent)
            true
        }.getOrDefault(false)

        return if (openedDialer) {
            PlaceCallResult(started = true, method = "ACTION_DIAL")
        } else {
            PlaceCallResult(started = false, method = "FAILED", reason = "BACKGROUND_LAUNCH_BLOCKED")
        }
    }
}
