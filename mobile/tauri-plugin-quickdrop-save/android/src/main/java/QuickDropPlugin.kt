package com.plugin.quickdrop_save

import android.app.Activity
import android.content.ContentValues
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin

@InvokeArg
class SaveFileArgs {
    lateinit var fileName: String
    lateinit var base64Data: String
}

@TauriPlugin
class QuickDropPlugin(private val activity: Activity) : Plugin(activity) {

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

            val uri = resolver.insert(collection, values)
                ?: throw Exception("MediaStore insert failed")

            resolver.openOutputStream(uri)?.use { out ->
                out.write(bytes)
            } ?: throw Exception("Cannot open output stream")

            values.clear()
            values.put(MediaStore.MediaColumns.IS_PENDING, 0)
            resolver.update(uri, values, null, null)

            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject("Save failed: ${e.message}")
        }
    }
}