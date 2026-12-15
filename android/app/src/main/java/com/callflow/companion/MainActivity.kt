package com.callflow.companion

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import com.google.android.material.switchmaterial.SwitchMaterial
import java.lang.ref.WeakReference

class MainActivity : AppCompatActivity() {

    private lateinit var prefs: SecurePrefs
    private lateinit var tvConnStatus: TextView
    private lateinit var tvDeviceDetails: TextView
    private lateinit var cardLastCall: LinearLayout
    private lateinit var tvLastLead: TextView
    private lateinit var btnRedial: Button
    private lateinit var btnCallPermission: Button
    private lateinit var btnRecordingPermission: Button
    private lateinit var btnOverlayPermission: Button
    private lateinit var btnBatteryOptimization: Button
    private lateinit var switchAutoCall: SwitchMaterial
    private lateinit var switchRecordingConsent: SwitchMaterial
    private lateinit var tvRecordingStatus: TextView
    private lateinit var tvPermSummary: TextView

    private val requestPermissions = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) {
        updatePermissionSummary()
        if (prefs.isPaired()) {
            val svc = Intent(this, CallFlowService::class.java).apply { action = CallFlowService.ACTION_RECONNECT }
            ContextCompat.startForegroundService(this, svc)
        }
    }

    private val serviceReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            when (intent?.action) {
                CallFlowService.BROADCAST_STATUS -> {
                    val status = intent.getStringExtra("status") ?: "DISCONNECTED"
                    val msg = intent.getStringExtra("message") ?: ""
                    renderConnectionState(status, msg)
                }
                CallFlowService.BROADCAST_DISPATCH -> {
                    refreshLastDispatchCard()
                    val callRequestId = intent.getStringExtra("callRequestId")
                    val rawPhone = intent.getStringExtra("rawPhone")
                    if (!rawPhone.isNullOrBlank() && CallFlowService.isMainForeground) {
                        autoOpenDialerIfFresh(rawPhone, callRequestId)
                    }
                }
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        prefs = SecurePrefs(this)
        tvConnStatus = findViewById(R.id.tvConnStatus)
        tvDeviceDetails = findViewById(R.id.tvDeviceDetails)
        cardLastCall = findViewById(R.id.cardLastCall)
        tvLastLead = findViewById(R.id.tvLastLead)
        btnRedial = findViewById(R.id.btnOpenDialerAgain)
        btnCallPermission = findViewById(R.id.btnCallPermission)
        btnRecordingPermission = findViewById(R.id.btnRecordingPermission)
        btnOverlayPermission = findViewById(R.id.btnOverlayPermission)
        btnBatteryOptimization = findViewById(R.id.btnBatteryOptimization)
        switchAutoCall = findViewById(R.id.switchAutoCall)
        switchRecordingConsent = findViewById(R.id.switchRecordingConsent)
        tvRecordingStatus = findViewById(R.id.tvRecordingStatus)
        tvPermSummary = findViewById(R.id.tvPermSummary)

        btnCallPermission.setOnClickListener {
            requestPermissions.launch(arrayOf(Manifest.permission.CALL_PHONE))
        }

        btnRecordingPermission.setOnClickListener {
            val audioPerm = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                Manifest.permission.READ_MEDIA_AUDIO
            } else {
                Manifest.permission.READ_EXTERNAL_STORAGE
            }
            requestPermissions.launch(arrayOf(audioPerm))
        }

        switchRecordingConsent.isChecked = CallRecordingHelper.getConsentEnabled(this)
        switchRecordingConsent.setOnCheckedChangeListener { _, isChecked ->
            CallRecordingHelper.setConsentEnabled(this, isChecked)
            if (isChecked && !CallRecordingHelper.hasAudioStoragePermission(this)) {
                val audioPerm = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    Manifest.permission.READ_MEDIA_AUDIO
                } else {
                    Manifest.permission.READ_EXTERNAL_STORAGE
                }
                requestPermissions.launch(arrayOf(audioPerm))
            }
            if (prefs.isPaired()) {
                val svc = Intent(this, CallFlowService::class.java).apply { action = CallFlowService.ACTION_RECONNECT }
                ContextCompat.startForegroundService(this, svc)
            }
            updatePermissionSummary()
        }

        switchAutoCall.isChecked = CallFlowService.isAutoCallEnabled(this)
        switchAutoCall.setOnCheckedChangeListener { _, isChecked ->
            CallFlowService.setAutoCallEnabled(this, isChecked)
            if (isChecked && !CallFlowService.hasCallPhonePermission(this)) {
                requestPermissions.launch(arrayOf(Manifest.permission.CALL_PHONE))
            }
            updatePermissionSummary()
        }

        btnOverlayPermission.setOnClickListener {
            openOverlaySettings()
        }

        btnBatteryOptimization.setOnClickListener {
            requestIgnoreBatteryOptimizations()
        }

        findViewById<Button>(R.id.btnPairDesktop).setOnClickListener {
            startActivity(Intent(this, PairingActivity::class.java))
        }

        findViewById<Button>(R.id.btnReconnect).setOnClickListener {
            if (!prefs.isPaired()) {
                startActivity(Intent(this, PairingActivity::class.java))
            } else {
                val svc = Intent(this, CallFlowService::class.java).apply { action = CallFlowService.ACTION_RECONNECT }
                ContextCompat.startForegroundService(this, svc)
            }
        }

        findViewById<Button>(R.id.btnDisconnect).setOnClickListener {
            startService(Intent(this, CallFlowService::class.java).apply {
                action = CallFlowService.ACTION_DISCONNECT
            })
            renderConnectionState("DISCONNECTED", "Paused by user")
        }

        findViewById<Button>(R.id.btnManagePermissions).setOnClickListener {
            showPermissionRationaleDialog()
        }

        findViewById<Button>(R.id.btnUnpair).setOnClickListener {
            startService(Intent(this, CallFlowService::class.java).apply {
                action = CallFlowService.ACTION_DISCONNECT
            })
            prefs.clearPairing()
            renderUnpairedState()
        }
    }

    override fun onStart() {
        super.onStart()
        val filter = IntentFilter().apply {
            addAction(CallFlowService.BROADCAST_STATUS)
            addAction(CallFlowService.BROADCAST_DISPATCH)
        }
        ContextCompat.registerReceiver(this, serviceReceiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)

        updatePermissionSummary()
        refreshLastDispatchCard()

        if (prefs.isPaired()) {
            tvDeviceDetails.text = "Desktop: ${prefs.serverUrl}\nAccount: ${prefs.pairedUserName ?: "CRM User"}"
            val svc = Intent(this, CallFlowService::class.java).apply { action = CallFlowService.ACTION_START }
            ContextCompat.startForegroundService(this, svc)
        } else {
            renderUnpairedState()
        }
    }

    override fun onResume() {
        super.onResume()
        CallFlowService.isMainForeground = true
        CallFlowService.activeMainActivity = WeakReference(this)
        updatePermissionSummary()
        refreshLastDispatchCard()

        val uiPrefs = getSharedPreferences(CallFlowService.UI_PREFS, MODE_PRIVATE)
        val rawPhone = uiPrefs.getString("lastDialPhone", null)
        val requestId = uiPrefs.getString("lastCallRequestId", null)
        val dispatchedAt = uiPrefs.getLong("lastDispatchAtMs", 0L)
        if (!rawPhone.isNullOrBlank() && System.currentTimeMillis() - dispatchedAt < 20_000L) {
            autoOpenDialerIfFresh(rawPhone, requestId)
        }
    }

    override fun onPause() {
        CallFlowService.isMainForeground = false
        if (CallFlowService.activeMainActivity?.get() === this) {
            CallFlowService.activeMainActivity = null
        }
        super.onPause()
    }

    override fun onStop() {
        runCatching { unregisterReceiver(serviceReceiver) }
        super.onStop()
    }

    private fun renderUnpairedState() {
        tvConnStatus.text = "Not Paired"
        tvDeviceDetails.text = "Tap 'Pair with Desktop' to scan the QR code or enter the pairing code from CallFlow CRM."
    }

    private fun renderConnectionState(status: String, message: String) {
        tvConnStatus.text = "$status — $message"
        if (prefs.isPaired()) {
            tvDeviceDetails.text = "Desktop: ${prefs.serverUrl}\nAccount: ${prefs.pairedUserName ?: "CRM User"}"
        }
    }

    private fun refreshLastDispatchCard() {
        val uiPrefs = getSharedPreferences(CallFlowService.UI_PREFS, MODE_PRIVATE)
        val leadName = uiPrefs.getString("lastLeadName", null)
        val phone = uiPrefs.getString("lastPhone", null)
        val dialPhone = uiPrefs.getString("lastDialPhone", null) ?: phone
        if (leadName.isNullOrBlank() || phone.isNullOrBlank() || dialPhone.isNullOrBlank()) {
            cardLastCall.visibility = View.GONE
            return
        }
        cardLastCall.visibility = View.VISIBLE
        tvLastLead.text = "$leadName\n$phone"
        btnRedial.setOnClickListener {
            CallFlowService.launchDialOrAutoCall(this, dialPhone, newTask = false)
        }
    }

    fun autoOpenDialerIfFresh(phoneNumber: String, callRequestId: String?) {
        val uiPrefs = getSharedPreferences(CallFlowService.UI_PREFS, MODE_PRIVATE)
        val alreadyDialed = uiPrefs.getString("lastAutoDialedRequestId", null)
        if (!callRequestId.isNullOrBlank() && callRequestId == alreadyDialed) return

        CallFlowService.launchDialOrAutoCall(this, phoneNumber, newTask = false, callRequestId = callRequestId)
    }

    private fun openOverlaySettings() {
        val overlayIntent = Intent(
            Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
            Uri.parse("package:$packageName")
        )
        runCatching { startActivity(overlayIntent) }
    }

    private fun requestIgnoreBatteryOptimizations() {
        val intent = Intent(
            Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
            Uri.parse("package:$packageName")
        )
        runCatching { startActivity(intent) }
    }

    private fun updatePermissionSummary() {
        val callPhoneOk = CallFlowService.hasCallPhonePermission(this)
        val autoCallOn = CallFlowService.isAutoCallEnabled(this)
        val audioPermOk = CallRecordingHelper.hasAudioStoragePermission(this)
        val consentOk = CallRecordingHelper.getConsentEnabled(this)
        val capability = CallRecordingHelper.detectCapability(this)
        val queuedCount = EncryptedRecordingQueue.pendingCount(this)
        val overlayOk = Settings.canDrawOverlays(this)
        val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
        val batteryOk = pm?.isIgnoringBatteryOptimizations(packageName) == true
        val notifOk = Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        val stateOk = CallLogSyncHelper.hasPhoneStatePermission(this)
        val logOk = CallLogSyncHelper.hasCallLogPermission(this)
        val camOk = ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
        val sims = TelecomCallHelper.getSimAccounts(this)
        val simSummary = if (sims.isNotEmpty()) sims.joinToString(", ") { "${it.label}: ${it.carrier ?: "Ready"}" } else if (stateOk) "Default SIM" else "Grant Phone State"

        btnCallPermission.visibility = if (callPhoneOk) View.GONE else View.VISIBLE
        btnRecordingPermission.visibility = if (audioPermOk) View.GONE else View.VISIBLE
        btnOverlayPermission.visibility = if (overlayOk) View.GONE else View.VISIBLE
        btnBatteryOptimization.visibility = if (batteryOk) View.GONE else View.VISIBLE
        switchAutoCall.isChecked = autoCallOn
        switchRecordingConsent.isChecked = consentOk

        tvRecordingStatus.text = "Recording Sync: ${capability.mode} • ${capability.note}" +
            (if (!consentOk) "\nAction needed: Turn ON 'Participant Consent Confirmed' above so recordings upload." else "") +
            (if (queuedCount > 0) "\nEncrypted Upload Queue: $queuedCount pending upload(s)" else "")

        tvPermSummary.text = buildString {
            append("• Direct Auto-Call (No extra tap on phone): ${if (callPhoneOk && autoCallOn) "Active" else if (callPhoneOk) "Paused (Dialer only)" else "Tap Allow Direct Auto-Call above"}\n")
            append("• Mobile SIMs (Telecom API): $simSummary\n")
            append("• OEM Call Recording Sync: ${if (audioPermOk) "${capability.mode} (${if (consentOk) "Consent Confirmed" else "Consent Needed"})" else "Grant Media Audio permission"}\n")
            append("• Keep Connection Alive (Unrestricted Battery): ${if (batteryOk) "Enabled" else "Recommended to prevent drops"}\n")
            append("• Background Auto-Dialer (Display over apps): ${if (overlayOk) "Enabled" else "Needed when app is minimized"}\n")
            append("• Notifications: ${if (notifOk) "Granted" else "Needed for background call alerts"}\n")
            append("• Phone State: ${if (stateOk) "Granted" else "Optional (detects ringing/ended)"}\n")
            append("• Call Log Sync: ${if (logOk) "Granted" else "Optional (syncs actual call duration)"}\n")
            append("• Camera: ${if (camOk) "Granted" else "Optional (for QR pairing)"}")
        }
    }

    private fun showPermissionRationaleDialog() {
        AlertDialog.Builder(this)
            .setTitle("App Permissions Explained")
            .setMessage(
                "CallFlow Companion only dials numbers you click inside your CallFlow CRM dashboard.\n\n" +
                    "• Make Phone Calls (Auto-Call): Automatically starts the SIM call without tapping Call again on your phone.\n" +
                    "• Notifications: Lets you see incoming call dispatches when minimized.\n" +
                    "• Phone State: Detects when your SIM call starts and ends.\n" +
                    "• Call Log: Reads duration of dispatched sales calls so CRM analytics stay accurate."
            )
            .setPositiveButton("Grant Permissions") { _, _ ->
                val toAsk = mutableListOf(
                    Manifest.permission.CALL_PHONE,
                    Manifest.permission.READ_PHONE_STATE,
                    Manifest.permission.READ_CALL_LOG,
                    Manifest.permission.CAMERA
                )
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    toAsk.add(Manifest.permission.POST_NOTIFICATIONS)
                    toAsk.add(Manifest.permission.READ_MEDIA_AUDIO)
                } else {
                    toAsk.add(Manifest.permission.READ_EXTERNAL_STORAGE)
                }
                requestPermissions.launch(toAsk.toTypedArray())
            }
            .setNegativeButton("Cancel", null)
            .show()
    }
}
