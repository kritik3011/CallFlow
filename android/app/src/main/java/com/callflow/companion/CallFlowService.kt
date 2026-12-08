package com.callflow.companion

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.telephony.PhoneStateListener
import android.telephony.TelephonyCallback
import android.telephony.TelephonyManager
import androidx.core.app.NotificationCompat
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.util.concurrent.TimeUnit

class CallFlowService : Service() {

    private lateinit var prefs: SecurePrefs
    private val mainHandler = Handler(Looper.getMainLooper())
    private val httpClient = OkHttpClient.Builder()
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .pingInterval(20, TimeUnit.SECONDS)
        .build()

    private var webSocket: WebSocket? = null
    private var isConnecting = false
    private var isConnected = false
    private var shouldRun = true

    private var activeCallRequestId: String? = null
    private var activeCallPhone: String? = null
    private var activeCallDispatchedAtMs: Long = 0L
    private var sawOffhook = false

    private var telephonyCallback: Any? = null
    @Suppress("DEPRECATION")
    private var legacyPhoneListener: PhoneStateListener? = null

    private val heartbeatRunnable = object : Runnable {
        override fun run() {
            sendHeartbeat()
            mainHandler.postDelayed(this, 15_000L)
        }
    }

    private val reconnectRunnable = Runnable {
        if (shouldRun && !isConnected && !isConnecting) {
            connectWebSocket(force = false)
        }
    }

    override fun onCreate() {
        super.onCreate()
        prefs = SecurePrefs(this)
        createNotificationChannels()
        startForeground(SERVICE_NOTIF_ID, buildStatusNotification("Connecting to CallFlow desktop..."))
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
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_RECONNECT -> {
                connectWebSocket(force = true)
            }
            ACTION_START, null -> {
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
        unregisterPhoneStateMonitor()
        webSocket?.close(1000, "Service stopped")
        webSocket = null
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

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
        previousSocket?.close(1000, "Reconnecting")

        broadcastStatus("CONNECTING", "Connecting to desktop...")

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
                mainHandler.removeCallbacks(reconnectRunnable)
                updateServiceNotification("Connected to CallFlow desktop")
                broadcastStatus("CONNECTED", "Connected to desktop")
                mainHandler.removeCallbacks(heartbeatRunnable)
                mainHandler.post(heartbeatRunnable)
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
                mainHandler.removeCallbacks(heartbeatRunnable)
                mainHandler.removeCallbacks(reconnectRunnable)
                updateServiceNotification("Disconnected ($reason)")
                broadcastStatus("DISCONNECTED", "Disconnected from desktop")
                if (shouldRun && code != 4001) {
                    mainHandler.postDelayed(reconnectRunnable, 5_000L)
                }
            }

            override fun onFailure(ws: WebSocket, t: Throwable, response: Response?) {
                if (ws !== webSocket) return
                webSocket = null
                isConnecting = false
                isConnected = false
                mainHandler.removeCallbacks(heartbeatRunnable)
                mainHandler.removeCallbacks(reconnectRunnable)
                updateServiceNotification("Reconnecting to desktop...")
                broadcastStatus("DISCONNECTED", t.message ?: "Connection lost")
                if (shouldRun) {
                    mainHandler.postDelayed(reconnectRunnable, 5_000L)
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

            if (phoneNumber.isBlank()) return

            activeCallRequestId = callRequestId
            activeCallPhone = phoneNumber
            activeCallDispatchedAtMs = System.currentTimeMillis()
            sawOffhook = false

            // Persist latest dispatched lead for MainActivity UI display and auto-dialer
            getSharedPreferences(UI_PREFS, MODE_PRIVATE).edit()
                .putString("lastLeadName", leadName)
                .putString("lastPhone", displayPhone)
                .putString("lastDialPhone", phoneNumber)
                .putString("lastCallRequestId", callRequestId)
                .putLong("lastDispatchAtMs", System.currentTimeMillis())
                .apply()

            broadcastCallDispatched(callRequestId, leadName, displayPhone, phoneNumber)

            // Launch native Android dialer pre-filled with the number (ACTION_DIAL: no automatic calling)
            val dialIntent = buildDialIntent(phoneNumber, newTask = true)

            // Also show high-priority tap-to-dial notification (handles locked screen / background restrictions)
            val dialPendingIntent = PendingIntent.getActivity(
                this,
                callRequestId.hashCode(),
                dialIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            postDialDispatchNotification(leadName, displayPhone, course, dialPendingIntent)

            val canBgLaunch = Settings.canDrawOverlays(this) || Build.VERSION.SDK_INT < Build.VERSION_CODES.Q
            if (!isMainForeground) {
                mainHandler.post {
                    runCatching {
                        if (canBgLaunch) {
                            markAutoDialed(this, callRequestId)
                        }
                        startActivity(dialIntent)
                    }
                }
            }

            sendWsEvent(
                "CALL_ACK",
                JSONObject().apply {
                    put("callRequestId", callRequestId)
                    put("status", if (isMainForeground || canBgLaunch) "DIALER_OPENED" else "RECEIVED_BY_PHONE")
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
        val reqId = activeCallRequestId ?: return
        val phone = activeCallPhone ?: return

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
            }
            TelephonyManager.CALL_STATE_IDLE -> {
                if (sawOffhook) {
                    sawOffhook = false
                    sendWsEvent(
                        "CALL_STATE_UPDATE",
                        JSONObject().apply {
                            put("callRequestId", reqId)
                            put("state", "COMPLETED")
                            put("source", "TELEPHONY_CALLBACK")
                        }
                    )
                    // Wait 1.5s for Android CallLog ContentProvider to flush the ended call, then sync if permitted
                    mainHandler.postDelayed({
                        val entry = CallLogSyncHelper.findRecentCallEntry(
                            this,
                            phone,
                            activeCallDispatchedAtMs
                        )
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
                        activeCallRequestId = null
                        activeCallPhone = null
                    }, 1_500L)
                }
            }
        }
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
                put(
                    "permissions",
                    JSONObject().apply {
                        put("readPhoneState", CallLogSyncHelper.hasPhoneStatePermission(this@CallFlowService))
                        put("readCallLog", CallLogSyncHelper.hasCallLogPermission(this@CallFlowService))
                    }
                )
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

        fun buildDialIntent(phoneNumber: String, newTask: Boolean = true): Intent {
            val cleaned = phoneNumber.trim().replace(Regex("[^0-9+*#]"), "")
            val targetPhone = if (cleaned.isNotBlank()) cleaned else phoneNumber.trim()
            return Intent(Intent.ACTION_DIAL, Uri.fromParts("tel", targetPhone, null)).apply {
                if (newTask) {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                }
            }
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
