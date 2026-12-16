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
import java.util.UUID

private const val TAG = "QuickDropPlugin"
private val QD_SERVICE_UUID: ParcelUuid = ParcelUuid.fromString("0000fff0-0000-1000-8000-00805f9b34fb")

@InvokeArg
class SaveFileArgs {
    lateinit var fileName: String
    lateinit var base64Data: String
}

@InvokeArg
class AdvertiseArgs {
    var ip: String = ""
    var port: Int = 8080
    var pairCode: String = ""
}

@TauriPlugin
class QuickDropPlugin(private val activity: Activity) : Plugin(activity) {

    private var advertiseCallback: AdvertiseCallback? = null
    private var scanCallback: ScanCallback? = null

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
            val uri = resolver.insert(collection, values) ?: throw Exception("MediaStore insert failed")
            resolver.openOutputStream(uri)?.use { out -> out.write(bytes) } ?: throw Exception("Cannot open output")
            values.clear()
            values.put(MediaStore.MediaColumns.IS_PENDING, 0)
            resolver.update(uri, values, null, null)
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject("Save failed: ${e.message}")
        }
    }

    // ============================================
    // Settings Intents
    // ============================================
    @Command
    fun openLocationSettings(invoke: Invoke) {
        val i = Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        activity.startActivity(i)
        invoke.resolve()
    }

    @Command
    fun openWifiSettings(invoke: Invoke) {
        val i = Intent(Settings.ACTION_WIFI_SETTINGS)
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        activity.startActivity(i)
        invoke.resolve()
    }

    @Command
    fun requestEnableBluetooth(invoke: Invoke) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val hasConnect = ContextCompat.checkSelfPermission(
                    activity,
                    Manifest.permission.BLUETOOTH_CONNECT
                ) == PackageManager.PERMISSION_GRANTED

                if (!hasConnect) {
                    ActivityCompat.requestPermissions(
                        activity,
                        arrayOf(
                            Manifest.permission.BLUETOOTH_CONNECT,
                            Manifest.permission.BLUETOOTH_SCAN
                        ),
                        1001
                    )
                    invoke.resolve()
                    return
                }
            }
            val i = Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE)
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            activity.startActivity(i)
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject("Bluetooth enable failed: ${e.message}")
        }
    }

    // ============================================
    // BLE Advertiser (QuickDrop service)
    // ============================================
    @Command
    fun startAdvertising(invoke: Invoke) {
        val args = invoke.parseArgs(AdvertiseArgs::class.java)
        try {
            val btManager = activity.getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager
            val adapter = btManager.adapter ?: throw Exception("No Bluetooth adapter")
            if (!adapter.isEnabled) throw Exception("Bluetooth not enabled")
            val advertiser = adapter.bluetoothLeAdvertiser ?: throw Exception("Advertise not supported")

            // Payload ساده: IP|Port|PairCode
            val payload = "${args.ip}|${args.port}|${args.pairCode}".toByteArray(StandardCharsets.UTF_8)

            val settings = AdvertiseSettings.Builder()
                .setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_LOW_LATENCY)
                .setTxPowerLevel(AdvertiseSettings.ADVERTISE_TX_POWER_HIGH)
                .setConnectable(false)
                .build()

            val data = AdvertiseData.Builder()
                .setIncludeDeviceName(true)
                .addServiceUuid(QD_SERVICE_UUID)
                .addServiceData(QD_SERVICE_UUID, payload)
                .build()

            advertiseCallback = object : AdvertiseCallback() {
                override fun onStartSuccess(settingsInEffect: AdvertiseSettings?) {
                    Log.i(TAG, "BLE advertising started")
                }
                override fun onStartFailure(errorCode: Int) {
                    Log.e(TAG, "BLE advertising failed: $errorCode")
                }
            }

            advertiser.startAdvertising(settings, data, advertiseCallback)
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject("Start advertising failed: ${e.message}")
        }
    }

    @Command
    fun stopAdvertising(invoke: Invoke) {
        try {
            val btManager = activity.getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager
            btManager.adapter?.bluetoothLeAdvertiser?.stopAdvertising(advertiseCallback)
            advertiseCallback = null
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject("Stop advertising failed: ${e.message}")
        }
    }

    // ============================================
    // BLE Scanner (فیلتر QuickDrop service)
    // ============================================
    @Command
    fun startScanner(invoke: Invoke) {
        try {
            val btManager = activity.getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager
            val adapter = btManager.adapter ?: throw Exception("No Bluetooth adapter")
            if (!adapter.isEnabled) throw Exception("Bluetooth not enabled")
            val scanner = adapter.bluetoothLeScanner ?: throw Exception("Scanner not supported")

            val filters = listOf(
                ScanFilter.Builder().setServiceUuid(QD_SERVICE_UUID).build()
            )
            val settings = ScanSettings.Builder()
                .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
                .build()

            scanCallback = object : ScanCallback() {
                override fun onScanResult(callbackType: Int, result: ScanResult) {
                    // Extract payload from service data
                    val record = result.scanRecord ?: return
                    val serviceData = record.getServiceData(QD_SERVICE_UUID) ?: return
                    val text = String(serviceData, StandardCharsets.UTF_8)
                    // text = ip|port|pair
                    Log.i(TAG, "Found QuickDrop device: $text")
                    // فعلاً فقط log؛ در ادامه به فرانت‌اند ارسال می‌شود
                }
            }
            scanner.startScan(filters, settings, scanCallback)
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject("Start scanner failed: ${e.message}")
        }
    }

    @Command
    fun stopScanner(invoke: Invoke) {
        try {
            val btManager = activity.getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager
            btManager.adapter?.bluetoothLeScanner?.stopScan(scanCallback)
            scanCallback = null
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject("Stop scanner failed: ${e.message}")
        }
    }
}