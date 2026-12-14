package com.callflow.companion

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.OptIn
import androidx.appcompat.app.AppCompatActivity
import androidx.camera.core.CameraSelector
import androidx.camera.core.ExperimentalGetImage
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.common.InputImage
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.util.concurrent.Executors

class PairingActivity : AppCompatActivity() {

    private lateinit var prefs: SecurePrefs
    private lateinit var previewView: PreviewView
    private lateinit var etServerUrl: EditText
    private lateinit var etPairingCode: EditText
    private lateinit var tvStatus: TextView
    private lateinit var btnPair: Button

    private val httpClient = OkHttpClient()
    private val cameraExecutor = Executors.newSingleThreadExecutor()
    private var scanCompleted = false

    private val requestCameraPermission = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) startCameraScanner()
        else tvStatus.text = "Camera permission denied — enter Server URL & Pairing Code manually."
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_pairing)

        prefs = SecurePrefs(this)
        previewView = findViewById(R.id.cameraPreview)
        etServerUrl = findViewById(R.id.etServerUrl)
        etPairingCode = findViewById(R.id.etPairingCode)
        tvStatus = findViewById(R.id.tvPairStatus)
        btnPair = findViewById(R.id.btnPairManual)

        prefs.serverUrl?.let { etServerUrl.setText(it) }

        findViewById<Button>(R.id.btnScanQr).setOnClickListener {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                startCameraScanner()
            } else {
                requestCameraPermission.launch(Manifest.permission.CAMERA)
            }
        }

        btnPair.setOnClickListener {
            val serverUrl = etServerUrl.text.toString().trim().trimEnd('/')
            val code = etPairingCode.text.toString().trim().uppercase()
            if (serverUrl.isBlank() || code.isBlank()) {
                Toast.makeText(this, "Enter Desktop Server URL and 6-character Pairing Code", Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }
            submitPairing(serverUrl, pairingCode = code, pairingToken = null)
        }
    }

    override fun onDestroy() {
        cameraExecutor.shutdown()
        super.onDestroy()
    }

    @OptIn(ExperimentalGetImage::class)
    private fun startCameraScanner() {
        previewView.visibility = View.VISIBLE
        scanCompleted = false
        tvStatus.text = "Point camera at the QR code shown on CallFlow CRM desktop..."

        val cameraProviderFuture = ProcessCameraProvider.getInstance(this)
        cameraProviderFuture.addListener({
            val cameraProvider = cameraProviderFuture.get()
            val preview = Preview.Builder().build().also {
                it.surfaceProvider = previewView.surfaceProvider
            }

            val scanner = BarcodeScanning.getClient()
            val analysis = ImageAnalysis.Builder()
                .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                .build()

            analysis.setAnalyzer(cameraExecutor) { imageProxy ->
                val mediaImage = imageProxy.image
                if (mediaImage == null || scanCompleted) {
                    imageProxy.close()
                    return@setAnalyzer
                }
                val image = InputImage.fromMediaImage(mediaImage, imageProxy.imageInfo.rotationDegrees)
                scanner.process(image)
                    .addOnSuccessListener { barcodes ->
                        for (barcode in barcodes) {
                            val raw = barcode.rawValue ?: continue
                            val parsed = runCatching { JSONObject(raw) }.getOrNull()
                            if (parsed != null && parsed.optString("app") == "CallFlowCRM") {
                                scanCompleted = true
                                val serverUrl = parsed.optString("serverUrl")
                                val pairingCode = parsed.optString("pairingCode")
                                val pairingToken = parsed.optString("pairingToken")
                                runOnUiThread {
                                    etServerUrl.setText(serverUrl)
                                    etPairingCode.setText(pairingCode)
                                    submitPairing(serverUrl, pairingCode, pairingToken)
                                }
                                break
                            }
                        }
                    }
                    .addOnCompleteListener { imageProxy.close() }
            }

            runCatching {
                cameraProvider.unbindAll()
                cameraProvider.bindToLifecycle(this, CameraSelector.DEFAULT_BACK_CAMERA, preview, analysis)
            }
        }, ContextCompat.getMainExecutor(this))
    }

    private fun submitPairing(serverUrl: String, pairingCode: String?, pairingToken: String?) {
        btnPair.isEnabled = false
        tvStatus.text = "Pairing with $serverUrl..."

        Thread {
            val payload = JSONObject().apply {
                if (!pairingCode.isNullOrBlank()) put("pairingCode", pairingCode)
                if (!pairingToken.isNullOrBlank()) put("pairingToken", pairingToken)
                put("deviceName", "${Build.MANUFACTURER} ${Build.MODEL}".trim())
                put("manufacturer", Build.MANUFACTURER)
                put("androidVersion", "Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})")
                put(
                    "permissions",
                    JSONObject().apply {
                        put("callPhone", CallFlowService.hasCallPhonePermission(this@PairingActivity))
                        put("readPhoneState", CallLogSyncHelper.hasPhoneStatePermission(this@PairingActivity))
                        put("readCallLog", CallLogSyncHelper.hasCallLogPermission(this@PairingActivity))
                        put("readMediaAudio", CallRecordingHelper.hasAudioStoragePermission(this@PairingActivity))
                    }
                )
                put("recordingCapability", CallRecordingHelper.detectCapability(this@PairingActivity).toJson())
            }

            val req = Request.Builder()
                .url("$serverUrl/api/devices/pair")
                .post(payload.toString().toRequestBody("application/json".toMediaType()))
                .build()

            val result = runCatching {
                httpClient.newCall(req).execute().use { resp ->
                    val bodyStr = resp.body?.string() ?: ""
                    val json = runCatching { JSONObject(bodyStr) }.getOrNull()
                    if (!resp.isSuccessful || json == null || !json.optBoolean("success", false)) {
                        val msg = json?.optJSONObject("error")?.optString("message")
                            ?: "HTTP ${resp.code}: Pairing failed"
                        throw IllegalStateException(msg)
                    }
                    json.getJSONObject("data")
                }
            }

            runOnUiThread {
                btnPair.isEnabled = true
                result.onSuccess { data ->
                    prefs.serverUrl = serverUrl
                    prefs.deviceId = data.getString("deviceId")
                    prefs.deviceToken = data.getString("deviceToken")
                    prefs.pairedUserName = data.optJSONObject("user")?.optString("name") ?: "User"

                    val svcIntent = Intent(this, CallFlowService::class.java).apply {
                        action = CallFlowService.ACTION_RECONNECT
                    }
                    ContextCompat.startForegroundService(this, svcIntent)
                    Toast.makeText(this, "Paired successfully!", Toast.LENGTH_SHORT).show()
                    finish()
                }.onFailure { err ->
                    scanCompleted = false
                    tvStatus.text = err.message ?: "Unable to connect to desktop server"
                }
            }
        }.start()
    }
}
