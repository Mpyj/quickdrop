package com.plugin.quickdrop_save

import android.Manifest
import android.app.Activity
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.bluetooth.le.AdvertiseCallback
import android.bluetooth.le.AdvertiseData
import android.bluetooth.le.AdvertiseSettings
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Environment
import android.os.ParcelUuid
import android.provider.MediaStore
import android.provider.Settings
import android.util.Base64
import android.util.Log
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin
import java.nio.charset.StandardCharsets

private const val TAG = "QuickDropPlugin"
private val QD_SERVICE_UUID: ParcelUuid = ParcelUuid.fromString("0000fff0-0000-1000-8000-00805f9b34fb")

@InvokeArg
class SaveFileArgs { lateinit var fileName: String; lateinit var base64Data: String }

@InvokeArg
class AdvertiseArgs { var deviceName: String = "" }

@TauriPlugin
class QuickDropPlugin(private val activity: Activity) : Plugin(activity) {

    private var advertiseCallback: AdvertiseCallback? = null
    private var scanCallback: ScanCallback? = null
    private var hotspotReservation: WifiManager.LocalOnlyHotspotReservation? = null

    // ============================================
    // Save to Downloads/QuickDrop
    // ============================================
    @Command
    fun saveToDownloads(invoke: Invoke) {
        val args = invoke.parseArgs(SaveFileArgs::class.java)
        try {
            val bytes = Base64.decode(args.base64Data, Base64.DEFAULT)
            val resolver = activity.contentResolver
            val collection = MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
            val relativePath = Environment.DIRECTORY_DOWNLOADS + "/QuickDrop/"
            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, args.fileName)
                put(MediaStore.MediaColumns.MIME_TYPE, "application/octet-stream")
                put(MediaStore.MediaColumns.RELATIVE_PATH, relativePath)
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
            val uri = resolver.insert(collection, values) ?: throw Exception("insert failed")
            resolver.openOutputStream(uri)?.use { it.write(bytes) } ?: throw Exception("open failed")
            values.clear(); values.put(MediaStore.MediaColumns.IS_PENDING, 0)
            resolver.update(uri, values, null, null)
            invoke.resolve()
        } catch (e: Exception) { invoke.reject("Save failed: ${e.message}") }
    }

    // ============================================
    // Settings Intents
    // ============================================
    @Command fun openLocationSettings(invoke: Invoke) {
        val i = Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS); i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        activity.startActivity(i); invoke.resolve()
    }

    @Command fun openWifiSettings(invoke: Invoke) {
        val i = Intent(Settings.ACTION_WIFI_SETTINGS); i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        activity.startActivity(i); invoke.resolve()
    }

    @Command fun requestEnableBluetooth(invoke: Invoke) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val hasConnect = ContextCompat.checkSelfPermission(activity, Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED
                if (!hasConnect) {
                    ActivityCompat.requestPermissions(activity, arrayOf(Manifest.permission.BLUETOOTH_CONNECT, Manifest.permission.BLUETOOTH_SCAN), 1001)
                    invoke.resolve(); return
                }
            }
            val i = Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE); i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            activity.startActivity(i); invoke.resolve()
        } catch (e: Exception) { invoke.reject("BT enable failed: ${e.message}") }
    }

    // ============================================
    // BLE Advertiser — فقط اسم دستگاه (برای Discovery سریع)
    // ============================================
    @Command
    fun startAdvertising(invoke: Invoke) {
        val args = invoke.parseArgs(AdvertiseArgs::class.java)
        try {
            val btManager = activity.getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager
            val adapter = btManager.adapter ?: throw Exception("No adapter")
            if (!adapter.isEnabled) throw Exception("BT off")
            val advertiser = adapter.bluetoothLeAdvertiser ?: throw Exception("No advertiser")

            val settings = AdvertiseSettings.Builder()
                .setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_LOW_LATENCY)
                .setTxPowerLevel(AdvertiseSettings.ADVERTISE_TX_POWER_HIGH)
                .setConnectable(false)
                .build()

            val data = AdvertiseData.Builder()
                .setIncludeDeviceName(true)
                .addServiceUuid(QD_SERVICE_UUID)
                .build()

            advertiseCallback = object : AdvertiseCallback() {
                override fun onStartSuccess(s: AdvertiseSettings?) { Log.i(TAG, "✅ Advertising started: ${args.deviceName}") }
                override fun onStartFailure(code: Int) { Log.e(TAG, "❌ Advertising failed: $code") }
            }
            advertiser.startAdvertising(settings, data, advertiseCallback)
            invoke.resolve()
        } catch (e: Exception) { invoke.reject("Start adv failed: ${e.message}") }
    }

    @Command fun stopAdvertising(invoke: Invoke) {
        try {
            val btManager = activity.getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager
            btManager.adapter?.bluetoothLeAdvertiser?.stopAdvertising(advertiseCallback)
            advertiseCallback = null; invoke.resolve()
        } catch (e: Exception) { invoke.reject("Stop adv failed: ${e.message}") }
    }

    // ============================================
    // BLE Scanner — پیدا کردن دستگاه‌های QuickDrop
    // ============================================
    @Command
    fun startScanner(invoke: Invoke) {
        try {
            val btManager = activity.getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager
            val adapter = btManager.adapter ?: throw Exception("No adapter")
            if (!adapter.isEnabled) throw Exception("BT off")
            val scanner = adapter.bluetoothLeScanner ?: throw Exception("No scanner")

            val filters = listOf(ScanFilter.Builder().setServiceUuid(QD_SERVICE_UUID).build())
            val settings = ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build()

            scanCallback = object : ScanCallback() {
                override fun onScanResult(callbackType: Int, result: ScanResult) {
                    val record = result.scanRecord ?: return
                    val name = record.deviceName ?: "دستگاه ناشناس"
                    Log.i(TAG, "FOUND_QD: $name | ${result.device.address}")
                }
            }
            scanner.startScan(filters, settings, scanCallback)
            invoke.resolve()
        } catch (e: Exception) { invoke.reject("Start scan failed: ${e.message}") }
    }

    @Command fun stopScanner(invoke: Invoke) {
        try {
            val btManager = activity.getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager
            btManager.adapter?.bluetoothLeScanner?.stopScan(scanCallback)
            scanCallback = null; invoke.resolve()
        } catch (e: Exception) { invoke.reject("Stop scan failed: ${e.message}") }
    }

    // ============================================
    // LocalOnlyHotspot — قلب انتقال فایل
    // ============================================
    @Command
    fun startHotspot(invoke: Invoke) {
        try {
            // چک مجوزها
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                val hasNearby = ContextCompat.checkSelfPermission(activity, Manifest.permission.NEARBY_WIFI_DEVICES) == PackageManager.PERMISSION_GRANTED
                if (!hasNearby) {
                    ActivityCompat.requestPermissions(activity, arrayOf(Manifest.permission.NEARBY_WIFI_DEVICES), 1002)
                    invoke.reject("NEARBY_WIFI_DEVICES permission needed")
                    return
                }
            } else {
                val hasLoc = ContextCompat.checkSelfPermission(activity, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                if (!hasLoc) {
                    ActivityCompat.requestPermissions(activity, arrayOf(Manifest.permission.ACCESS_FINE_LOCATION), 1003)
                    invoke.reject("ACCESS_FINE_LOCATION permission needed")
                    return
                }
            }

            val wifiManager = activity.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
            wifiManager.startLocalOnlyHotspot(object : WifiManager.LocalOnlyHotspotCallback() {
                override fun onStarted(reservation: WifiManager.LocalOnlyHotspotReservation) {
                    hotspotReservation = reservation
                    val ssid = reservation.softApConfiguration.ssid
                    val pass = reservation.softApConfiguration.passphrase
                    Log.i(TAG, "✅ Hotspot started: SSID=$ssid PASS=$pass")
                    invoke.resolve()
                }
                override fun onFailed(reason: Int) {
                    Log.e(TAG, "❌ Hotspot failed: $reason")
                    invoke.reject("Hotspot failed: $reason")
                }
                override fun onStopped() {
                    Log.i(TAG, "Hotspot stopped")
                }
            }, null)
        } catch (e: Exception) { invoke.reject("Start hotspot failed: ${e.message}") }
    }

    @Command
    fun stopHotspot(invoke: Invoke) {
        try {
            hotspotReservation?.close()
            hotspotReservation = null
            invoke.resolve()
        } catch (e: Exception) { invoke.reject("Stop hotspot failed: ${e.message}") }
    }
}