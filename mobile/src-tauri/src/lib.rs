//! QuickDrop Mobile - Entry Point

use base64::Engine;
use quickdrop_core::{
    auth,
    config::ConfigManager,
    network,
    server,
    state::{AppState, ReceivedFile, SharedFile},
    transfer::TransferManager,
};

// ============================================
// Helper — HTTP Client (آفلاین / بدون Proxy)
// ============================================

fn create_http_client(timeout_secs: u64) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .no_proxy()
        .timeout(std::time::Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| format!("خطا در ساخت HTTP Client: {}", e))
}

// ============================================
// Tauri Commands — App Info
// ============================================

#[tauri::command]
async fn get_app_info(state: tauri::State<'_, AppState>) -> Result<serde_json::Value, String> {
    Ok(serde_json::json!({
        "lan_ip": state.lan_ip.to_string(),
        "pair_code": state.pair_code.to_string(),
    }))
}

// ============================================
// Tauri Commands — Connect to Device
// ============================================

#[tauri::command]
async fn connect_to_pc(pc_ip: String, pc_port: u16, pair_code: String) -> Result<String, String> {
    let url = format!("http://{}:{}/pair?code={}", pc_ip, pc_port, pair_code);
    let client = create_http_client(5)?;

    let res = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("خطا در اتصال: {}", e))?;

    let status = res.status();
    let text = res.text().await.map_err(|e| e.to_string())?;

    if !status.is_success() {
        return Err(format!("Pair Code اشتباه: {}", text));
    }

    let token = text
        .strip_prefix("OK:")
        .ok_or("پاسخ نامعتبر از سرور")?
        .to_string();

    println!("✅ به دستگاه وصل شدیم");
    Ok(token)
}

// ============================================
// Tauri Commands — Upload
// ============================================

#[tauri::command]
async fn upload_start(
    pc_ip: String,
    pc_port: u16,
    token: String,
    file_name: String,
    file_size: u64,
) -> Result<String, String> {
    let client = create_http_client(15)?;
    let url = format!("http://{}:{}/upload/init", pc_ip, pc_port);

    let res = client
        .post(&url)
        .header("Authorization", format!("Bearer {}", token))
        .json(&serde_json::json!({
            "file_name": file_name,
            "file_size": file_size,
        }))
        .send()
        .await
        .map_err(|e| format!("init: {}", e))?;

    if !res.status().is_success() {
        return Err(format!("init fail: {}", res.text().await.unwrap_or_default()));
    }

    let json: serde_json::Value = res.json().await.map_err(|e| e.to_string())?;
    let session_id = json["session_id"].as_str().ok_or("session_id نیومد")?.to_string();
    Ok(session_id)
}

#[tauri::command]
async fn upload_chunk(
    pc_ip: String,
    pc_port: u16,
    token: String,
    session_id: String,
    chunk: Vec<u8>,
) -> Result<serde_json::Value, String> {
    let client = create_http_client(30)?;
    let url = format!("http://{}:{}/upload/chunk/{}", pc_ip, pc_port, session_id);

    let res = client
        .post(&url)
        .header("Authorization", format!("Bearer {}", token))
        .body(chunk)
        .send()
        .await
        .map_err(|e| format!("chunk: {}", e))?;

    if !res.status().is_success() {
        return Err(format!("chunk fail: {}", res.text().await.unwrap_or_default()));
    }

    res.json().await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn upload_complete(
    pc_ip: String,
    pc_port: u16,
    token: String,
    session_id: String,
) -> Result<serde_json::Value, String> {
    let client = create_http_client(15)?;
    let url = format!("http://{}:{}/upload/complete/{}", pc_ip, pc_port, session_id);

    let res = client
        .post(&url)
        .header("Authorization", format!("Bearer {}", token))
        .send()
        .await
        .map_err(|e| format!("complete: {}", e))?;

    if !res.status().is_success() {
        return Err(format!("complete fail: {}", res.text().await.unwrap_or_default()));
    }

    res.json().await.map_err(|e| e.to_string())
}

// ============================================
// Tauri Commands — Download
// ============================================

#[tauri::command]
async fn fetch_shared_files(
    pc_ip: String,
    pc_port: u16,
    token: String,
) -> Result<Vec<serde_json::Value>, String> {
    let client = create_http_client(15)?;
    let url = format!("http://{}:{}/share", pc_ip, pc_port);

    let res = client
        .get(&url)
        .header("Authorization", format!("Bearer {}", token))
        .send()
        .await
        .map_err(|e| format!("share: {}", e))?;

    if !res.status().is_success() {
        return Err(format!("share fail: {}", res.text().await.unwrap_or_default()));
    }

    let json: Vec<serde_json::Value> = res.json().await.map_err(|e| e.to_string())?;
    Ok(json)
}

#[tauri::command]
async fn download_file(
    app: tauri::AppHandle,
    pc_ip: String,
    pc_port: u16,
    token: String,
    file_id: String,
    file_name: String,
) -> Result<String, String> {
    use tauri_plugin_quickdrop_save::QuickDropSaveExt;

    let client = create_http_client(60)?;
    let url = format!("http://{}:{}/download/{}?t={}", pc_ip, pc_port, file_id, token);

    let res = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("download: {}", e))?;

    if !res.status().is_success() {
        return Err(format!("download fail: {}", res.text().await.unwrap_or_default()));
    }

    let bytes = res.bytes().await.map_err(|e| format!("bytes: {}", e))?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);

    app.quickdrop_save()
        .save_to_downloads(tauri_plugin_quickdrop_save::SaveRequest {
            file_name: file_name.clone(),
            base64_data: b64,
        })
        .map_err(|e| format!("save: {}", e))?;

    println!("✅ فایل ذخیره شد: Downloads/QuickDrop/{}", file_name);
    Ok(format!("Downloads/QuickDrop/{}", file_name))
}

// ============================================
// Platform — Permissions
// ============================================

#[tauri::command]
async fn get_bluetooth_state() -> Result<String, String> { Ok("off".to_string()) }

#[tauri::command]
async fn get_wifi_state() -> Result<String, String> { Ok("off".to_string()) }

#[tauri::command]
async fn check_location_permission() -> Result<String, String> { Ok("granted".to_string()) }

#[tauri::command]
async fn request_enable_bluetooth(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_quickdrop_save::QuickDropSaveExt;
    app.quickdrop_save()
        .request_enable_bluetooth()
        .map_err(|e| format!("{:?}", e))
}

#[tauri::command]
async fn request_enable_wifi(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_quickdrop_save::QuickDropSaveExt;
    app.quickdrop_save()
        .open_wifi_settings()
        .map_err(|e| format!("{:?}", e))
}

#[tauri::command]
async fn open_location_settings(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_quickdrop_save::QuickDropSaveExt;
    app.quickdrop_save()
        .open_location_settings()
        .map_err(|e| format!("{:?}", e))
}

// ============================================
// Platform — BLE Advertise & Scan
// ============================================

#[tauri::command]
async fn start_ble_advertising(app: tauri::AppHandle, device_name: String) -> Result<(), String> {
    use tauri_plugin_quickdrop_save::QuickDropSaveExt;
    app.quickdrop_save()
        .start_advertising(tauri_plugin_quickdrop_save::AdvertiseRequest { device_name })
        .map_err(|e| format!("{:?}", e))
}

#[tauri::command]
async fn stop_ble_advertising(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_quickdrop_save::QuickDropSaveExt;
    app.quickdrop_save()
        .stop_advertising()
        .map_err(|e| format!("{:?}", e))
}

#[tauri::command]
async fn start_ble_scanner(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_quickdrop_save::QuickDropSaveExt;
    app.quickdrop_save()
        .start_scanner()
        .map_err(|e| format!("{:?}", e))
}

#[tauri::command]
async fn stop_ble_scanner(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_quickdrop_save::QuickDropSaveExt;
    app.quickdrop_save()
        .stop_scanner()
        .map_err(|e| format!("{:?}", e))
}

// ============================================
// Platform — Hotspot
// ============================================

#[tauri::command]
async fn start_hotspot(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_quickdrop_save::QuickDropSaveExt;
    app.quickdrop_save()
        .start_hotspot()
        .map_err(|e| format!("{:?}", e))
}

#[tauri::command]
async fn stop_hotspot(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_quickdrop_save::QuickDropSaveExt;
    app.quickdrop_save()
        .stop_hotspot()
        .map_err(|e| format!("{:?}", e))
}

// ============================================
// Legacy (mock) — به‌زودی جایگزین می‌شود
// ============================================

#[tauri::command]
async fn start_device_scan() -> Result<Vec<serde_json::Value>, String> {
    tokio::time::sleep(tokio::time::Duration::from_millis(1500)).await;
    Ok(vec![serde_json::json!({
        "id": "demo-1",
        "name": "Parsa-PC",
        "type": "desktop",
        "rssi": -42,
    })])
}

#[tauri::command]
async fn connect_to_device(device_id: String) -> Result<serde_json::Value, String> {
    println!("🔗 اتصال به: {}", device_id);
    Ok(serde_json::json!({ "success": true }))
}

// ============================================
// Main Entry
// ============================================

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    println!("🌐 QuickDrop Mobile starting...");

    let lan_ip = match network::get_lan_ip() {
        Ok(ip) => ip.to_string(),
        Err(e) => {
            eprintln!("⚠️ خطا در IP: {}", e);
            "127.0.0.1".to_string()
        }
    };

    let config = ConfigManager::new();
    let saved_path = tauri::async_runtime::block_on(config.get_save_path());
    let saved_received: Vec<ReceivedFile> =
        tauri::async_runtime::block_on(config.get_received_files());
    let saved_shared: Vec<SharedFile> =
        tauri::async_runtime::block_on(config.get_shared_files());

    let transfer = TransferManager::new(saved_path);
    let token = auth::generate_token();
    let pair_code = auth::generate_pair_code();

    println!("🔐 Pair Code: {}", pair_code);

    let state = AppState::new(
        token,
        pair_code,
        lan_ip,
        transfer,
        config,
        saved_received,
        saved_shared,
    );

    let server_state = state.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = server::start_server(server_state).await {
            eprintln!("❌ خطا در سرور: {}", e);
        }
    });

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_blec::init())
        .plugin(tauri_plugin_quickdrop_save::init())
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            get_app_info,
            connect_to_pc,
            upload_start,
            upload_chunk,
            upload_complete,
            fetch_shared_files,
            download_file,
            get_bluetooth_state,
            get_wifi_state,
            check_location_permission,
            request_enable_bluetooth,
            request_enable_wifi,
            open_location_settings,
            start_ble_advertising,
            stop_ble_advertising,
            start_ble_scanner,
            stop_ble_scanner,
            start_hotspot,
            stop_hotspot,
            start_device_scan,
            connect_to_device,
        ])
        .setup(move |_app| {
            println!("🌐 QuickDrop Mobile آماده‌ست");
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("خطا در اجرای Tauri Mobile");
}