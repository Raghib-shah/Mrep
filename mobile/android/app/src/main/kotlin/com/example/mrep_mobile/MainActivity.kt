package com.example.mrep_mobile

import android.content.Context
import android.content.pm.PackageManager
import android.content.pm.Signature
import android.location.Location
import android.location.LocationManager
import android.os.Build
import android.os.Debug
import android.os.Handler
import android.os.Looper
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.util.Base64
import java.io.File
import java.math.BigInteger
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.Signature as CryptoSignature
import java.security.spec.ECGenParameterSpec
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * HARDENING (2026-12-12) — `mrep/security` platform channel.
 *
 * Provides signals Dart cannot get by itself:
 *  - deviceSignals: signing-certificate SHA-256 (repackaged-app check),
 *    debugger attached, Frida/Xposed/LSPosed traces;
 *  - networkPosition: Android NETWORK_PROVIDER (cell/Wi-Fi) position as
 *    an independent cross-check against the GPS fix.
 *
 * Honest limits: all of this runs on the phone, so a rooted device or a
 * repackaged app that removes this code can lie to / bypass it. That is
 * what Play Integrity + server-side signature verification are for
 * (paid accounts, outstanding). This channel stops casual tampering.
 */
class MainActivity : FlutterActivity() {
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "mrep/security")
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "deviceSignals" -> result.success(deviceSignals())
                    "networkPosition" -> networkPosition { pos -> result.success(pos) }
                    // Real EC P-256 device key (audit B3/M15/M18):
                    // Android Keystore, StrongBox when available.
                    "deviceKeyEnsure" -> runKeyOp(result) { deviceKeyEnsure() }
                    "deviceKeySign" -> {
                        val data = call.argument<String>("data")
                        if (data == null) {
                            result.error("BAD_ARGS", "data (base64) required", null)
                        } else {
                            runKeyOp(result) { deviceKeySign(data) }
                        }
                    }
                    "deviceKeyWipe" -> runKeyOp(result) {
                        deviceKeyWipe()
                        null
                    }
                    else -> result.notImplemented()
                }
            }
    }

    private fun deviceSignals(): Map<String, Any?> {
        val hooks = hookTraces()
        return mapOf(
            "signatureSha256" to signingCertSha256(),
            "debuggerAttached" to (Debug.isDebuggerConnected() || Debug.waitingForDebugger()),
            "hookDetected" to hooks.isNotEmpty(),
            "hookDetails" to hooks.joinToString(","),
        )
    }

    /** SHA-256 (lowercase hex) of the first signing certificate. */
    private fun signingCertSha256(): String? {
        return try {
            val signatures: Array<Signature> = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                val info = packageManager.getPackageInfo(
                    packageName,
                    PackageManager.GET_SIGNING_CERTIFICATES,
                )
                info.signingInfo?.apkContentsSigners ?: emptyArray()
            } else {
                @Suppress("DEPRECATION")
                val info = packageManager.getPackageInfo(
                    packageName,
                    PackageManager.GET_SIGNATURES,
                )
                @Suppress("DEPRECATION")
                info.signatures ?: emptyArray()
            }
            val cert = signatures.firstOrNull()?.toByteArray() ?: return null
            MessageDigest.getInstance("SHA-256").digest(cert)
                .joinToString("") { "%02x".format(it) }
        } catch (e: Exception) {
            null
        }
    }

    /**
     * Best-effort hooking-tool traces. Deliberately conservative: only
     * positive traces count, absence proves nothing (a good hider wins).
     */
    private fun hookTraces(): List<String> {
        val found = mutableListOf<String>()
        for (cls in listOf(
            "de.robv.android.xposed.XposedBridge",
            "org.lsposed.lspd.core.Main",
            "com.saurik.substrate.MS",
        )) {
            try {
                Class.forName(cls)
                found.add(cls)
            } catch (_: Throwable) {
                // Not loaded — the normal case.
            }
        }
        try {
            val maps = File("/proc/self/maps").readText()
            for (needle in listOf("frida", "xposed", "lsposed", "substrate")) {
                if (maps.contains(needle, ignoreCase = true)) found.add("maps:$needle")
            }
        } catch (_: Exception) {
        }
        for (path in listOf("/data/local/tmp/frida-server", "/data/local/tmp/re.frida.server")) {
            try {
                if (File(path).exists()) found.add(path)
            } catch (_: Exception) {
            }
        }
        return found
    }

    /**
     * One NETWORK_PROVIDER position (cell/Wi-Fi), fresh if possible,
     * else a last-known fix no older than 10 minutes. Null when the
     * provider is off, permission is missing, or nothing arrives in
     * ~5 s — absence must never block (indoors it is often absent).
     */
    private fun networkPosition(reply: (Map<String, Any?>?) -> Unit) {
        val done = AtomicBoolean(false)
        fun finish(pos: Location?) {
            if (!done.compareAndSet(false, true)) return
            if (pos == null) {
                reply(null)
                return
            }
            val mock: Boolean = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                pos.isMock
            } else {
                @Suppress("DEPRECATION")
                pos.isFromMockProvider
            }
            reply(
                mapOf(
                    "lat" to pos.latitude,
                    "lng" to pos.longitude,
                    "accuracy" to if (pos.hasAccuracy()) pos.accuracy.toDouble() else null,
                    "timestampMs" to pos.time,
                    "mock" to mock,
                ),
            )
        }
        try {
            val lm = getSystemService(Context.LOCATION_SERVICE) as LocationManager
            val provider = LocationManager.NETWORK_PROVIDER
            if (!lm.isProviderEnabled(provider)) {
                finish(null)
                return
            }
            val handler = Handler(Looper.getMainLooper())
            handler.postDelayed({ finish(freshLastKnown(lm, provider)) }, 5000)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                lm.getCurrentLocation(
                    provider,
                    null,
                    Executors.newSingleThreadExecutor(),
                ) { loc -> handler.post { finish(loc ?: freshLastKnown(lm, provider)) } }
            } else {
                @Suppress("DEPRECATION")
                lm.requestSingleUpdate(provider, { loc -> finish(loc) }, Looper.getMainLooper())
            }
        } catch (e: SecurityException) {
            finish(null)
        } catch (e: Exception) {
            finish(null)
        }
    }

    private fun freshLastKnown(lm: LocationManager, provider: String): Location? {
        return try {
            @Suppress("MissingPermission")
            val last = lm.getLastKnownLocation(provider) ?: return null
            val ageMs = System.currentTimeMillis() - last.time
            if (ageMs in 0..(10 * 60 * 1000)) last else null
        } catch (e: Exception) {
            null
        }
    }

    // ---- Device key: EC P-256 in Android Keystore ----
    //
    // Alias "mrep_device_key_v1". Generation tries StrongBox first
    // (API 28+), then falls back to the default Keystore (TEE where
    // present, software otherwise). keyStorage is reported honestly from
    // KeyInfo.securityLevel / isInsideSecureHardware — never assumed.
    // publicKey is base64 SubjectPublicKeyInfo DER (Keystore's
    // PublicKey.encoded), signatures are base64 raw ECDSA r||s.

    private val deviceKeyAlias = "mrep_device_key_v1"
    private val keyExecutor = Executors.newSingleThreadExecutor()

    private fun runKeyOp(
        result: MethodChannel.Result,
        op: () -> Map<String, Any?>?,
    ) {
        keyExecutor.execute {
            try {
                val value = op()
                Handler(Looper.getMainLooper()).post { result.success(value) }
            } catch (e: Exception) {
                Handler(Looper.getMainLooper()).post {
                    result.error("DEVICE_KEY_ERROR", e.message, null)
                }
            }
        }
    }

    private fun keyStore(): KeyStore =
        KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private fun deviceKeyEnsure(): Map<String, Any?> {
        val ks = keyStore()
        if (!ks.containsAlias(deviceKeyAlias)) {
            generateDeviceKey(strongBox = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P)
        }
        val entry = ks.getEntry(deviceKeyAlias, null) as KeyStore.PrivateKeyEntry
        return mapOf(
            "publicKey" to Base64.encodeToString(
                entry.certificate.publicKey.encoded,
                Base64.NO_WRAP,
            ),
            "keyStorage" to if (isHardwareBacked(entry.privateKey)) "hardware" else "software",
            "keyAlgorithm" to "ES256",
        )
    }

    private fun generateDeviceKey(strongBox: Boolean) {
        val spec = KeyGenParameterSpec.Builder(
            deviceKeyAlias,
            KeyProperties.PURPOSE_SIGN,
        )
            .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
            .setDigests(KeyProperties.DIGEST_SHA256)
            .setUserAuthenticationRequired(false)
        if (strongBox && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            spec.setIsStrongBoxBacked(true)
        }
        try {
            val generator = KeyPairGenerator.getInstance(
                KeyProperties.KEY_ALGORITHM_EC,
                "AndroidKeyStore",
            )
            generator.initialize(spec.build())
            generator.generateKeyPair()
        } catch (e: StrongBoxUnavailableException) {
            // No StrongBox on this phone: TEE/software Keystore instead.
            generateDeviceKey(strongBox = false)
        } catch (e: Exception) {
            // Some OEMs throw ProviderException for StrongBox; retry
            // without it once, then let real failures surface.
            if (strongBox) generateDeviceKey(strongBox = false) else throw e
        }
    }

    private fun isHardwareBacked(privateKey: PrivateKey): Boolean {
        return try {
            val factory = KeyFactory.getInstance(privateKey.algorithm, "AndroidKeyStore")
            val info = factory.getKeySpec(privateKey, KeyInfo::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                info.securityLevel == KeyProperties.SECURITY_LEVEL_STRONGBOX ||
                    info.securityLevel == KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT
            } else {
                @Suppress("DEPRECATION")
                info.isInsideSecureHardware
            }
        } catch (e: Exception) {
            false // unknown -> report software, never over-claim
        }
    }

    private fun deviceKeySign(dataBase64: String): Map<String, Any?> {
        deviceKeyEnsure()
        val ks = keyStore()
        val entry = ks.getEntry(deviceKeyAlias, null) as KeyStore.PrivateKeyEntry
        val signer = CryptoSignature.getInstance("SHA256withECDSA")
        signer.initSign(entry.privateKey)
        signer.update(Base64.decode(dataBase64, Base64.DEFAULT))
        val der = signer.sign()
        return mapOf(
            "signature" to Base64.encodeToString(derToRawEcdsa(der), Base64.NO_WRAP),
        )
    }

    private fun deviceKeyWipe() {
        val ks = keyStore()
        if (ks.containsAlias(deviceKeyAlias)) ks.deleteEntry(deviceKeyAlias)
    }

    /** DER ECDSA-Sig-Value SEQUENCE { r INTEGER, s INTEGER } -> r||s (32+32). */
    private fun derToRawEcdsa(der: ByteArray): ByteArray {
        var offset = 0
        require(der[offset++].toInt() == 0x30) { "bad DER signature" }
        // Sequence length (short or long form; ECDSA sigs are small).
        var seqLen = der[offset++].toInt() and 0xFF
        if (seqLen and 0x80 != 0) {
            val n = seqLen and 0x7F
            seqLen = 0
            repeat(n) { seqLen = (seqLen shl 8) or (der[offset++].toInt() and 0xFF) }
        }
        fun readInt(): ByteArray {
            require(der[offset++].toInt() == 0x02) { "bad DER integer" }
            val len = der[offset++].toInt() and 0xFF
            val bytes = der.copyOfRange(offset, offset + len)
            offset += len
            // Strip sign padding, left-pad to 32.
            val magnitude = BigInteger(1, bytes).toByteArray()
            val unsigned = if (magnitude.size > 32) {
                magnitude.copyOfRange(magnitude.size - 32, magnitude.size)
            } else {
                magnitude
            }
            val out = ByteArray(32)
            unsigned.copyInto(out, 32 - unsigned.size)
            return out
        }
        return readInt() + readInt()
    }
}
