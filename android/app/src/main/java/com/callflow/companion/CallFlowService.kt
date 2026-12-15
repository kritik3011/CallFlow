package com.callflow.companion

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.telephony.PhoneStateListener
import android.telephony.TelephonyCallback
import android.telephony.TelephonyManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.lang.ref.WeakReference
import java.util.concurrent.TimeUnit

class CallFlowService : Service() {

    private lateinit var prefs: SecurePrefs
    private val mainHandler = Handler(Looper.getMainLooper())
    private val httpClient = OkHttpClient.Builder()
        .connectTimeout(12, TimeUnit.SECONDS)
        .writeTimeout(12, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .pingInterval(45, TimeUnit.SECONDS)
        .retryOnConnectionFailure(true)
        .build()

    private var webSocket: WebSocket? = null
    private var isConnecting = false
    private var isConnected = false
    private var shouldRun = true
    private var reconnectAttempt = 0
    private var connectStartedAtMs = 0L

    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null

    private var activeCallRequestId: String? = null
    private var activeCallPhone: String? = null
    private var activeCallDispatchedAtMs: Long = 0L
    private var sawOffhook = false
    private var incomingStartedAtMs: Long = 0L
    private var incomingSawOffhook = false

    private var telephonyCallback: Any? = null
    @Suppress("DEPRECATION")
    private var legacyPhoneListener: PhoneStateListener? = null

    private val heartbeatRunnable = object : Runnable {
        override fun run() {
            if (!shouldRun) return
            if (isConnected) {
                sendHeartbeat()
                EncryptedRecordingQueue.drainAsync(this@CallFlowService, prefs)
            } else if (isConnecting && System.currentTimeMillis() - connectStartedAtMs > 25_000L) {
                isConnecting = false
                connectWebSocket(force = true)
            } else if (!isConnecting) {
                connectWebSocket(force = false)
            }
            mainHandler.postDelayed(this, 20_000L)
        }
    }

    private val reconnectRunnable = Runnable {
        if (shouldRun && !isConnected && !isConnecting) {
            connectWebSocket(force = false)
        }
    }

    private val delayedDisconnectBroadcast = Runnable {
        if (!isConnected && shouldRun) {
            updateServiceNotification("Reconnecting to desktop...")
            broadcastStatus("DISCONNECTED", "Reconnecting to desktop...")
        }
    }

    private val networkAvailableReconnect = Runnable {
        if (shouldRun && !isConnected && !isConnecting) {
            reconnectAttempt = 0
            connectWebSocket(force = false)
        }
    }

    override fun onCreate() {
        super.onCreate()
        prefs = SecurePrefs(this)
        createNotificationChannels()
        startForeground(SERVICE_NOTIF_ID, buildStatusNotification("Connecting to CallFlow desktop..."))
        acquireLocks()
        registerNetworkMonitor()
        registerPhoneStateMonitor()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        shouldRun = true
        when (intent?.action) {
            ACTION_DISCONNECT -> {
                shouldRun = false
                isConnected = false
                isConnecting = false
                mainHandler.removeCallbacks(heartbeatRunnable)
                mainHandler.removeCallbacks(reconnectRunnable)
                webSocket?.close(1000, "Disconnected by user")
                webSocket = null
                releaseLocks()
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_RECONNECT -> {
                reconnectAttempt = 0
                acquireLocks()
                connectWebSocket(force = true)
            }
            ACTION_START, null -> {
                acquireLocks()
                if (isConnected) {
                    broadcastStatus("CONNECTED", "Connected to desktop")
                } else if (isConnecting) {
                    broadcastStatus("CONNECTING", "Connecting to desktop...")
                } else {
                    connectWebSocket(force = false)
                }
            }
        }
        return START_STICKY
    }

    override fun onDestroy() {
        shouldRun = false
        isConnected = false
        isConnecting = false
        mainHandler.removeCallbacksAndMessages(null)
        unregisterNetworkMonitor()
        unregisterPhoneStateMonitor()
        releaseLocks()
        webSocket?.close(1000, "Service stopped")
        webSocket = null
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun acquireLocks() {
        runCatching {
            if (wakeLock?.isHeld != true) {
                val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "CallFlow::SocketWakeLock").apply {
                    setReferenceCounted(false)
                    acquire()
                }
            }
            if (wifiLock?.isHeld != true) {
                val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
                @Suppress("DEPRECATION")
                wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "CallFlow::SocketWifiLock").apply {
                    setReferenceCounted(false)
                    acquire()
                }
            }
        }
    }

    private fun releaseLocks() {
        runCatching {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        }
        runCatching {
            if (wifiLock?.isHeld == true) wifiLock?.release()
        }
    }

    private fun registerNetworkMonitor() {
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
        val cb = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                if (!shouldRun) return
                mainHandler.removeCallbacks(networkAvailableReconnect)
                mainHandler.postDelayed(networkAvailableReconnect, 400L)
            }

            override fun onLost(network: Network) {
                if (!shouldRun) return
                mainHandler.postDelayed({
                    if (shouldRun && !isConnected && !isConnecting) {
                        connectWebSocket(force = false)
                    }
                }, 2_500L)
            }
        }
        networkCallback = cb
        runCatching { cm.registerDefaultNetworkCallback(cb) }
    }

    private fun unregisterNetworkMonitor() {
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
        networkCallback?.let { runCatching { cm.unregisterNetworkCallback(it) } }
        networkCallback = null
    }

    private fun nextReconnectDelayMs(): Long {
        val delays = longArrayOf(1_500L, 3_000L, 5_000L, 8_000L)
        val idx = reconnectAttempt.coerceAtMost(delays.lastIndex)
        reconnectAttempt = (reconnectAttempt + 1).coerceAtMost(delays.lastIndex)
        return delays[idx]
    }

    private fun connectWebSocket(force: Boolean = false) {
        val serverUrl = prefs.serverUrl?.trimEnd('/') ?: return
        val deviceToken = prefs.deviceToken ?: return
        if (!force && (isConnected || isConnecting)) return

        mainHandler.removeCallbacks(reconnectRunnable)
        mainHandler.removeCallbacks(heartbeatRunnable)

        val previousSocket = webSocket
        webSocket = null
        isConnected = false
        isConnecting = true
        connectStartedAtMs = System.currentTimeMillis()
        previousSocket?.close(1000, "Reconnecting")

        if (!force) {
            broadcastStatus("CONNECTING", "Connecting to desktop...")
        }

        val wsUrl = serverUrl
            .replaceFirst("https://", "wss://")
            .replaceFirst("http://", "ws://") + "/ws/device"

        val request = Request.Builder()
            .url(wsUrl)
            .addHeader("Authorization", "Bearer $deviceToken")
            .build()

        webSocket = httpClient.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(ws: WebSocket, response: Response) {
                if (ws !== webSocket) return
                isConnecting = false
                isConnected = true
                reconnectAttempt = 0
                mainHandler.removeCallbacks(reconnectRunnable)
                mainHandler.removeCallbacks(delayedDisconnectBroadcast)
                updateServiceNotification("Connected to CallFlow desktop")
                broadcastStatus("CONNECTED", "Connected to desktop")
                mainHandler.removeCallbacks(heartbeatRunnable)
                mainHandler.post(heartbeatRunnable)
                EncryptedRecordingQueue.drainAsync(this@CallFlowService, prefs)
            }

            override fun onMessage(ws: WebSocket, text: String) {
                if (ws !== webSocket) return
                handleServerMessage(text)
            }

            override fun onClosed(ws: WebSocket, code: Int, reason: String) {
                if (ws !== webSocket) return
                webSocket = null
                isConnecting = false
                isConnected = false
                mainHandler.removeCallbacks(reconnectRunnable)
                if (code == 4001) {
                    shouldRun = false
                    mainHandler.removeCallbacks(heartbeatRunnable)
                    mainHandler.removeCallbacks(delayedDisconnectBroadcast)
                    updateServiceNotification("Device unpaired")
                    broadcastStatus("DISCONNECTED", "Device unpaired from desktop")
                } else if (shouldRun) {
                    val delay = nextReconnectDelayMs()
                    mainHandler.postDelayed(reconnectRunnable, delay)
                    mainHandler.removeCallbacks(delayedDisconnectBroadcast)
                    mainHandler.postDelayed(delayedDisconnectBroadcast, 5_000L)
                    mainHandler.removeCallbacks(heartbeatRunnable)
                    mainHandler.postDelayed(heartbeatRunnable, 20_000L)
                } else {
                    mainHandler.removeCallbacks(heartbeatRunnable)
                    updateServiceNotification("Disconnected ($reason)")
                    broadcastStatus("DISCONNECTED", "Disconnected from desktop")
                }
            }

            override fun onFailure(ws: WebSocket, t: Throwable, response: Response?) {
                if (ws !== webSocket) return
                webSocket = null
                isConnecting = false
                isConnected = false
                mainHandler.removeCallbacks(reconnectRunnable)
                if (shouldRun) {
                    val delay = nextReconnectDelayMs()
                    mainHandler.postDelayed(reconnectRunnable, delay)
                    mainHandler.removeCallbacks(delayedDisconnectBroadcast)
                    mainHandler.postDelayed(delayedDisconnectBroadcast, 5_000L)
                    mainHandler.removeCallbacks(heartbeatRunnable)
                    mainHandler.postDelayed(heartbeatRunnable, 20_000L)
                }
            }
        })
    }

    private fun handleServerMessage(raw: String) {
        val json = runCatching { JSONObject(raw) }.getOrNull() ?: return
        val type = json.optString("type")
        val payload = json.optJSONObject("payload") ?: return

        if (type == "CALL_DISPATCH") {
            val callRequestId = payload.optString("callRequestId")
            val leadName = payload.optString("leadName", "Lead")
            val phoneNumber = payload.optString("phoneNumber")
            val displayPhone = payload.optString("displayPhone", phoneNumber)
            val course = payload.optString("courseInterest", "")
            val simSlot = if (payload.has("simSlot") && !payload.isNull("simSlot")) payload.optInt("simSlot", -1).takeIf { it >= 0 } else null

            if (phoneNumber.isBlank()) return

            val uiPrefs = getSharedPreferences(UI_PREFS, MODE_PRIVATE)
            val prevId = uiPrefs.getString("lastCallRequestId", null)
            val prevAt = uiPrefs.getLong("lastDispatchAtMs", 0L)
            if (callRequestId.isNotBlank() && callRequestId == prevId && System.currentTimeMillis() - prevAt < 30_000L) {
                val alreadyAcked = uiPrefs.getString("lastAutoDialedRequestId", null) == callRequestId
                sendWsEvent(
                    "CALL_ACK",
                    JSONObject().apply {
                        put("callRequestId", callRequestId)
                        put("status", if (alreadyAcked) "DIALER_OPENED" else "RECEIVED_BY_PHONE")
                    }
                )
                return
            }

            if (shouldDirectAutoCall(this) && TelecomCallHelper.isDeviceInCall(this)) {
                sendWsEvent(
                    "CALL_ACK",
                    JSONObject().apply {
                        put("callRequestId", callRequestId)
                        put("status", "FAILED")
                        put("reason", "BUSY_IN_CALL")
                    }
                )
                return
            }

            activeCallRequestId = callRequestId
            activeCallPhone = phoneNumber
            activeCallDispatchedAtMs = System.currentTimeMillis()
            sawOffhook = false

            // Launch native SIM call via TelecomManager.placeCall when permitted, else fallback to ACTION_CALL / ACTION_DIAL
            val useDirectCall = shouldDirectAutoCall(this)
            val dispatchIntent = buildDialIntent(phoneNumber, useDirectCall = useDirectCall, newTask = true)
            val notifDialIntent = buildDialIntent(phoneNumber, useDirectCall = false, newTask = true)
            val autoPendingIntent = PendingIntent.getActivity(
                this,
                callRequestId.hashCode(),
                dispatchIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            val notifPendingIntent = PendingIntent.getActivity(
                this,
                callRequestId.hashCode() + 1,
                notifDialIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            val canBgLaunch = Settings.canDrawOverlays(this) || Build.VERSION.SDK_INT < Build.VERSION_CODES.Q

            var ackStatus = if (isMainForeground || canBgLaunch) "DIALER_OPENED" else "RECEIVED_BY_PHONE"
            mainHandler.postAtFrontOfQueue {
                val telecomResult = TelecomCallHelper.placeSimCall(
                    context = this,
                    phoneNumber = phoneNumber,
                    simSlot = simSlot,
                    useDirectCall = useDirectCall,
                    newTask = true
                )
                if (telecomResult.started) {
                    markAutoDialed(this, callRequestId)
                } else {
                    val fgActivity = activeMainActivity?.get()
                    if (isMainForeground && fgActivity != null && !fgActivity.isFinishing) {
                        fgActivity.autoOpenDialerIfFresh(phoneNumber, callRequestId)
                    } else {
                        runCatching { autoPendingIntent.send() }
                    }
                }
            }
            if (useDirectCall && hasCallPhonePermission(this)) {
                ackStatus = "DIALER_OPENED"
            }

            // Persist latest dispatched lead for MainActivity UI display and auto-dialer
            uiPrefs.edit()
                .putString("lastLeadName", leadName)
                .putString("lastPhone", displayPhone)
                .putString("lastDialPhone", phoneNumber)
                .putString("lastCallRequestId", callRequestId)
                .putInt("lastSimSlot", simSlot ?: -1)
                .putLong("lastDispatchAtMs", System.currentTimeMillis())
                .apply()

            broadcastCallDispatched(callRequestId, leadName, displayPhone, phoneNumber)
            postDialDispatchNotification(leadName, displayPhone, course, notifPendingIntent)

            sendWsEvent(
                "CALL_ACK",
                JSONObject().apply {
                    put("callRequestId", callRequestId)
                    put("status", ackStatus)
                }
            )
        }
    }

    private fun registerPhoneStateMonitor() {
        if (!CallLogSyncHelper.hasPhoneStatePermission(this)) return
        val tm = getSystemService(Context.TELEPHONY_SERVICE) as? TelephonyManager ?: return

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val cb = object : TelephonyCallback(), TelephonyCallback.CallStateListener {
                override fun onCallStateChanged(state: Int) {
                    handleTelephonyStateChange(state)
                }
            }
            telephonyCallback = cb
            runCatching { tm.registerTelephonyCallback(mainExecutor, cb) }
        } else {
            @Suppress("DEPRECATION")
            val listener = object : PhoneStateListener() {
                @Deprecated("Deprecated in Java")
                override fun onCallStateChanged(state: Int, phoneNumber: String?) {
                    handleTelephonyStateChange(state)
                }
            }
            legacyPhoneListener = listener
            @Suppress("DEPRECATION")
            runCatching { tm.listen(listener, PhoneStateListener.LISTEN_CALL_STATE) }
        }
    }

    private fun unregisterPhoneStateMonitor() {
        val tm = getSystemService(Context.TELEPHONY_SERVICE) as? TelephonyManager ?: return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            (telephonyCallback as? TelephonyCallback)?.let {
                runCatching { tm.unregisterTelephonyCallback(it) }
            }
        } else {
            @Suppress("DEPRECATION")
            legacyPhoneListener?.let {
                runCatching { tm.listen(it, PhoneStateListener.LISTEN_NONE) }
            }
        }
    }

    private fun handleTelephonyStateChange(state: Int) {
        val reqId = activeCallRequestId
        val phone = activeCallPhone

        if (reqId == null || phone == null) {
            when (state) {
                TelephonyManager.CALL_STATE_RINGING -> {
                    incomingStartedAtMs = System.currentTimeMillis()
                }
                TelephonyManager.CALL_STATE_OFFHOOK -> {
                    incomingSawOffhook = true
                    if (incomingStartedAtMs == 0L) incomingStartedAtMs = System.currentTimeMillis()
                }
                TelephonyManager.CALL_STATE_IDLE -> {
                    if (incomingSawOffhook) {
                        val startedAt = incomingStartedAtMs
                        val endedAt = System.currentTimeMillis()
                        incomingSawOffhook = false
                        incomingStartedAtMs = 0L
                        mainHandler.postDelayed({
                            syncStandaloneCallAndRecording(startedAt, endedAt)
                        }, 2_500L)
                    } else {
                        incomingStartedAtMs = 0L
                    }
                }
            }
            return
        }

        when (state) {
            TelephonyManager.CALL_STATE_RINGING -> {
                sendWsEvent(
                    "CALL_STATE_UPDATE",
                    JSONObject().apply {
                        put("callRequestId", reqId)
                        put("state", "RINGING")
                        put("source", "TELEPHONY_CALLBACK")
                    }
                )
            }
            TelephonyManager.CALL_STATE_OFFHOOK -> {
                sawOffhook = true
                sendWsEvent(
                    "CALL_STATE_UPDATE",
                    JSONObject().apply {
                        put("callRequestId", reqId)
                        put("state", "ANSWERED")
                        put("source", "TELEPHONY_CALLBACK")
                    }
                )
                val capability = CallRecordingHelper.detectCapability(this)
                val consentOk = CallRecordingHelper.getConsentEnabled(this)
                val initialRecStatus = when {
                    !consentOk -> "CONSENT_REQUIRED"
                    capability.mode == "OEM_DIALER_SYNC" -> "RECORDING"
                    capability.mode == "PERMISSION_REQUIRED" -> "UNAVAILABLE"
                    else -> "NOT_SUPPORTED"
                }
                if (initialRecStatus == "RECORDING") {
                    updateServiceNotification("Call in progress • Recording sync active")
                }
                sendWsEvent(
                    "RECORDING_STATUS",
                    JSONObject().apply {
                        put("callRequestId", reqId)
                        put("status", initialRecStatus)
                        put("consentObtained", consentOk)
                        put("consentMethod", if (consentOk) "PRE_CALL_IN_APP_CONFIRMATION" else "NOT_CONFIRMED")
                        put("capabilityNote", capability.note)
                    }
                )
            }
            TelephonyManager.CALL_STATE_IDLE -> {
                if (sawOffhook) {
                    sawOffhook = false
                    updateServiceNotification(if (isConnected) "Connected to CallFlow desktop" else "Reconnecting...")
                    sendWsEvent(
                        "CALL_STATE_UPDATE",
                        JSONObject().apply {
                            put("callRequestId", reqId)
                            put("state", "COMPLETED")
                            put("source", "TELEPHONY_CALLBACK")
                        }
                    )
                    // Wait 2.5s for Android CallLog & OEM Call Recorder to flush to storage, then sync safely
                    val callEndedAtMs = System.currentTimeMillis()
                    val startedAtMs = activeCallDispatchedAtMs
                    mainHandler.postDelayed({
                        val entry = CallLogSyncHelper.findRecentCallEntry(this, phone, startedAtMs)
                        if (entry != null) {
                            sendWsEvent(
                                "CALL_LOG_SYNC",
                                JSONObject().apply {
                                    put("callRequestId", reqId)
                                    put("externalCallId", entry.externalCallId)
                                    put("phoneNumber", entry.phoneNumber)
                                    put("direction", entry.direction)
                                    put("status", entry.status)
                                    put("startedAt", entry.startedAtIso)
                                    put("endedAt", entry.endedAtIso)
                                    put("durationSeconds", entry.durationSeconds)
                                }
                            )
                        }
                        processRecordingAfterCall(reqId, phone, startedAtMs, callEndedAtMs)
                        activeCallRequestId = null
                        activeCallPhone = null
                    }, 2_500L)
                }
            }
        }
    }

    private fun syncStandaloneCallAndRecording(startedAtMs: Long, endedAtMs: Long) {
        val serverUrl = prefs.serverUrl?.trimEnd('/') ?: return
        val deviceToken = prefs.deviceToken ?: return
        val entry = CallLogSyncHelper.findRecentCallEntry(this, "", startedAtMs) ?: return

        Thread {
            val payload = JSONObject().apply {
                put("externalCallId", entry.externalCallId)
                put("phoneNumber", entry.phoneNumber)
                put("direction", entry.direction)
                put("status", entry.status)
                put("startedAt", entry.startedAtIso)
                put("endedAt", entry.endedAtIso)
                put("durationSeconds", entry.durationSeconds)
            }
            val req = Request.Builder()
                .url("$serverUrl/api/calls/sync")
                .addHeader("Authorization", "Bearer $deviceToken")
                .post(payload.toString().toRequestBody("application/json".toMediaType()))
                .build()

            val syncedCallId = runCatching {
                httpClient.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) return@use null
                    val body = JSONObject(resp.body?.string() ?: "{}")
                    body.optJSONObject("data")?.optJSONArray("calls")?.optJSONObject(0)?.optString("id")
                }
            }.getOrNull()

            if (!syncedCallId.isNullOrBlank()) {
                processRecordingAfterCall(syncedCallId, entry.phoneNumber, startedAtMs, endedAtMs)
            }
        }.start()
    }

    private fun processRecordingAfterCall(
        callRequestId: String,
        phone: String,
        startedAtMs: Long,
        endedAtMs: Long,
        attempt: Int = 1
    ) {
        val capability = CallRecordingHelper.detectCapability(this)
        val consentOk = CallRecordingHelper.getConsentEnabled(this)
        if (!consentOk) {
            sendWsEvent(
                "RECORDING_STATUS",
                JSONObject().apply {
                    put("callRequestId", callRequestId)
                    put("status", "CONSENT_REQUIRED")
                    put("consentObtained", false)
                    put("capabilityNote", "Recording skipped because participant consent confirmation is off.")
                }
            )
            return
        }
        if (!capability.hasMediaPermission) {
            sendWsEvent(
                "RECORDING_STATUS",
                JSONObject().apply {
                    put("callRequestId", callRequestId)
                    put("status", "UNAVAILABLE")
                    put("consentObtained", true)
                    put("capabilityNote", capability.note)
                }
            )
            return
        }

        val located = CallRecordingHelper.findRecentOemRecording(this, phone, startedAtMs, endedAtMs)
        if (located != null) {
            sendWsEvent(
                "RECORDING_STATUS",
                JSONObject().apply {
                    put("callRequestId", callRequestId)
                    put("status", "PROCESSING")
                    put("consentObtained", true)
                    put("consentMethod", "PRE_CALL_IN_APP_CONFIRMATION")
                    put("capabilityNote", capability.note)
                }
            )
            EncryptedRecordingQueue.enqueue(
                context = this,
                callRequestId = callRequestId,
                located = located,
                consentObtained = true,
                consentMethod = "PRE_CALL_IN_APP_CONFIRMATION",
                capabilityNote = capability.note
            )
            EncryptedRecordingQueue.drainAsync(this, prefs) {
                broadcastStatus(
                    if (isConnected) "CONNECTED" else "DISCONNECTED",
                    if (isConnected) "Connected to desktop" else "Reconnecting to desktop..."
                )
            }
            return
        }

        // OEM dialers (Samsung OneUI / Xiaomi / Vivo) often take 4-15s after hangup to flush .m4a to MediaStore
        if (attempt < 4) {
            if (attempt == 1 && capability.mode == "OEM_DIALER_SYNC") {
                sendWsEvent(
                    "RECORDING_STATUS",
                    JSONObject().apply {
                        put("callRequestId", callRequestId)
                        put("status", "PROCESSING")
                        put("consentObtained", true)
                        put("consentMethod", "PRE_CALL_IN_APP_CONFIRMATION")
                        put("capabilityNote", "Waiting for OEM call recording file to finalize...")
                    }
                )
            }
            val retryDelayMs = when (attempt) {
                1 -> 4_000L
                2 -> 6_000L
                else -> 8_000L
            }
            mainHandler.postDelayed({
                processRecordingAfterCall(callRequestId, phone, startedAtMs, endedAtMs, attempt + 1)
            }, retryDelayMs)
            return
        }

        sendWsEvent(
            "RECORDING_STATUS",
            JSONObject().apply {
                put("callRequestId", callRequestId)
                put("status", if (capability.mode == "OEM_DIALER_SYNC") "UNAVAILABLE" else "NOT_SUPPORTED")
                put("consentObtained", true)
                put("capabilityNote", capability.note)
            }
        )
    }

    private fun sendHeartbeat() {
        if (!isConnected) return
        val bm = getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
        val battery = bm?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        val caps = cm?.getNetworkCapabilities(cm.activeNetwork)
        val networkType = when {
            caps?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true -> "Wi-Fi"
            caps?.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) == true -> "Mobile"
            else -> "Unknown"
        }

        sendWsEvent(
            "HEARTBEAT",
            JSONObject().apply {
                if (battery != null && battery in 0..100) put("batteryLevel", battery)
                put("networkType", networkType)
                put("telecomInCall", TelecomCallHelper.isDeviceInCall(this@CallFlowService))
                put("simAccounts", TelecomCallHelper.getSimAccountsJson(this@CallFlowService))
                put(
                    "permissions",
                    JSONObject().apply {
                        put("callPhone", hasCallPhonePermission(this@CallFlowService))
                        put("readPhoneState", CallLogSyncHelper.hasPhoneStatePermission(this@CallFlowService))
                        put("readCallLog", CallLogSyncHelper.hasCallLogPermission(this@CallFlowService))
                        put("readMediaAudio", CallRecordingHelper.hasAudioStoragePermission(this@CallFlowService))
                    }
                )
                put("recordingCapability", CallRecordingHelper.detectCapability(this@CallFlowService).toJson())
            }
        )
    }

    private fun sendWsEvent(type: String, payload: JSONObject) {
        val frame = JSONObject().apply {
            put("type", type)
            put("payload", payload)
        }
        webSocket?.send(frame.toString())
    }

    private fun broadcastStatus(status: String, message: String) {
        sendBroadcast(
            Intent(BROADCAST_STATUS).apply {
                setPackage(packageName)
                putExtra("status", status)
                putExtra("message", message)
            }
        )
    }

    private fun broadcastCallDispatched(
        callRequestId: String,
        leadName: String,
        displayPhone: String,
        rawPhone: String
    ) {
        sendBroadcast(
            Intent(BROADCAST_DISPATCH).apply {
                setPackage(packageName)
                putExtra("callRequestId", callRequestId)
                putExtra("leadName", leadName)
                putExtra("displayPhone", displayPhone)
                putExtra("rawPhone", rawPhone)
            }
        )
    }

    private fun createNotificationChannels() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val statusChannel = NotificationChannel(
            STATUS_CHANNEL_ID,
            "Desktop Connection Status",
            NotificationManager.IMPORTANCE_LOW
        )
        val dispatchChannel = NotificationChannel(
            DISPATCH_CHANNEL_ID,
            "Incoming Desktop Call Dispatch",
            NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = "Alerts you to tap and dial a lead sent from CallFlow CRM"
        }
        nm.createNotificationChannel(statusChannel)
        nm.createNotificationChannel(dispatchChannel)
    }

    private fun buildStatusNotification(text: String): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, STATUS_CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_phone_call)
            .setContentTitle("CallFlow Companion")
            .setContentText(text)
            .setContentIntent(openIntent)
            .setOngoing(true)
            .build()
    }

    private fun updateServiceNotification(text: String) {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(SERVICE_NOTIF_ID, buildStatusNotification(text))
    }

    private fun postDialDispatchNotification(
        leadName: String,
        displayPhone: String,
        course: String,
        dialPendingIntent: PendingIntent
    ) {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val subtitle = if (course.isNotBlank()) "$displayPhone • $course" else displayPhone
        val notif = NotificationCompat.Builder(this, DISPATCH_CHANNEL_ID)
            .setSmallIcon(android.R.drawable.sym_call_outgoing)
            .setContentTitle("Call Lead: $leadName")
            .setContentText(subtitle)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setAutoCancel(true)
            .setTimeoutAfter(20_000L)
            .setContentIntent(dialPendingIntent)
            .setFullScreenIntent(dialPendingIntent, true)
            .addAction(android.R.drawable.sym_action_call, "Open Dialer", dialPendingIntent)
            .build()
        nm.notify(DISPATCH_NOTIF_ID, notif)
    }

    companion object {
        const val ACTION_START = "com.callflow.companion.START"
        const val ACTION_RECONNECT = "com.callflow.companion.RECONNECT"
        const val ACTION_DISCONNECT = "com.callflow.companion.DISCONNECT"
        const val BROADCAST_STATUS = "com.callflow.companion.STATUS_CHANGED"
        const val BROADCAST_DISPATCH = "com.callflow.companion.CALL_DISPATCHED"
        const val UI_PREFS = "callflow_ui_prefs"

        @Volatile
        var isMainForeground: Boolean = false

        @Volatile
        var activeMainActivity: WeakReference<MainActivity>? = null

        fun hasCallPhonePermission(context: Context): Boolean {
            return ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.CALL_PHONE
            ) == PackageManager.PERMISSION_GRANTED
        }

        fun isAutoCallEnabled(context: Context): Boolean {
            return context.getSharedPreferences(UI_PREFS, MODE_PRIVATE)
                .getBoolean("autoDirectCall", true)
        }

        fun setAutoCallEnabled(context: Context, enabled: Boolean) {
            context.getSharedPreferences(UI_PREFS, MODE_PRIVATE).edit()
                .putBoolean("autoDirectCall", enabled)
                .apply()
        }

        fun shouldDirectAutoCall(context: Context): Boolean {
            return hasCallPhonePermission(context) && isAutoCallEnabled(context)
        }

        fun buildDialIntent(phoneNumber: String, useDirectCall: Boolean = false, newTask: Boolean = true): Intent {
            val cleaned = phoneNumber.trim().replace(Regex("[^0-9+*#]"), "")
            val targetPhone = if (cleaned.isNotBlank()) cleaned else phoneNumber.trim()
            val action = if (useDirectCall) Intent.ACTION_CALL else Intent.ACTION_DIAL
            return Intent(action, Uri.fromParts("tel", targetPhone, null)).apply {
                if (newTask) {
                    addFlags(
                        Intent.FLAG_ACTIVITY_NEW_TASK or
                            Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or
                            Intent.FLAG_ACTIVITY_CLEAR_TOP
                    )
                }
            }
        }

        fun launchDialOrAutoCall(
            context: Context,
            phoneNumber: String,
            newTask: Boolean = true,
            callRequestId: String? = null,
            simSlot: Int? = null
        ): Boolean {
            val res = TelecomCallHelper.placeSimCall(
                context = context,
                phoneNumber = phoneNumber,
                simSlot = simSlot,
                useDirectCall = shouldDirectAutoCall(context),
                newTask = newTask
            )
            if (res.started && callRequestId != null) {
                markAutoDialed(context, callRequestId)
            }
            return res.started
        }

        fun markAutoDialed(context: Context, callRequestId: String?) {
            if (callRequestId.isNullOrBlank()) return
            context.getSharedPreferences(UI_PREFS, MODE_PRIVATE).edit()
                .putString("lastAutoDialedRequestId", callRequestId)
                .apply()
        }

        private const val STATUS_CHANNEL_ID = "callflow_status"
        private const val DISPATCH_CHANNEL_ID = "callflow_dispatch"
        private const val SERVICE_NOTIF_ID = 1001
        private const val DISPATCH_NOTIF_ID = 1002
    }
}
