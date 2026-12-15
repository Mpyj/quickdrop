// QuickDrop Mobile - Frontend Logic

import { invoke } from "@tauri-apps/api/core";

// ============================================
// Types
// ============================================

interface InfoResponse {
    lan_ip: string;
    pair_code: string;
}

interface Device {
    id: string;
    name: string;
    type: "desktop" | "mobile" | "unknown";
    rssi: number;
}

interface SelectedFile {
    name: string;
    path: string;
    size: number;
    icon: string;
}

interface PcConnection {
    ip: string;
    port: number;
    token: string;
    pairCode: string;
}

interface SharedFile {
    id: string;
    name: string;
    size: number;
}

// ============================================
// State
// ============================================

const appState = {
    lanIp: "---.---.---.---",
    pairCode: "----",
    token: "",
    conn: null as PcConnection | null,
};

const selectedFiles: SelectedFile[] = [];
const scannedDevices: Device[] = [];
let pendingFiles: File[] = [];

const permissionsState = {
    location: false,
    wifi: false,
    bluetooth: false,
};

// ============================================
// DOM Helpers
// ============================================

function $(id: string): HTMLElement | null {
    return document.getElementById(id);
}

function setText(id: string, text: string): void {
    const el = $(id);
    if (el) el.textContent = text;
}

function formatBytes(bytes: number): string {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

function escapeHtml(text: string): string {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

function showToast(msg: string, type: "info" | "success" | "error" = "info"): void {
    const container = $("toast-container");
    if (!container) return;
    const toast = document.createElement("div");
    toast.className = `toast ${type}`;
    toast.textContent = msg;
    container.appendChild(toast);
    setTimeout(() => toast.remove(), 3000);
}

// ============================================
// Screen Management
// ============================================

function showScreen(id: string): void {
    document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
    const screen = document.getElementById(id);
    if (screen) screen.classList.add('active');
}

// ============================================
// Wizard Navigation
// ============================================

function setupWizardNavigation(): void {
    document.querySelectorAll('.wizard-back-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
            const target = (btn as HTMLElement).dataset.back;
            if (target) showScreen(target + '-screen');
        });
    });

    $("landing-send-btn")?.addEventListener('click', () => {
        showScreen('permissions-screen');
        requestBlePermissions();
    });

    $("landing-receive-btn")?.addEventListener('click', () => {
        showScreen('receive-screen');
        refreshReceiveView();
    });

    $("landing-qr-btn")?.addEventListener('click', () => {
        showScreen('find-device-screen');
        scanDevices();
    });

    $("perm-next-btn")?.addEventListener('click', () => {
        showScreen('select-files-screen');
    });

    $("files-next-btn")?.addEventListener('click', () => {
        if (!appState.conn) {
            openConnectModal();
            return;
        }
        startUpload();
    });

    $("select-files-btn")?.addEventListener('click', handleSelectFiles);

    document.querySelectorAll('.discovery-tab').forEach((tab) => {
        tab.addEventListener('click', () => {
            const tabId = (tab as HTMLElement).dataset.tab;
            document.querySelectorAll('.discovery-tab').forEach(t => t.classList.remove('active'));
            tab.classList.add('active');
            document.querySelectorAll('.discovery-panel').forEach(p => p.classList.remove('active'));
            const panel = document.getElementById(tabId + '-panel');
            if (panel) panel.classList.add('active');

            if (tabId === "bluetooth") scanDevices();
            if (tabId === "qr") renderQr();
        });
    });

    $("refresh-devices-btn")?.addEventListener('click', () => {
        scanDevices();
    });

    $("cancel-transfer-btn")?.addEventListener('click', () => {
        showScreen('landing-screen');
    });

    $("open-connect-modal-btn")?.addEventListener('click', openConnectModal);
    $("receive-connect-btn")?.addEventListener('click', openConnectModal);
    $("receive-disconnect-btn")?.addEventListener('click', disconnectFrom);
}

// ============================================
// QR Code Generator (بدون نیاز به کتابخانه سنگین - SVG خالص)
// ============================================

async function renderQr(): Promise<void> {
    const el = $("qr-content");
    if (!el) return;

    const payload = JSON.stringify({
        ip: appState.lanIp,
        pair: appState.pairCode,
        port: 8080,
    });

    try {
        // استفاده از QRCode ایمپورت شده به صورت داینامیک از global یا fallback
        const QRCodeLib = (window as any).QRCode;
        if (QRCodeLib) {
            const svg = await QRCodeLib.toString(payload, { type: "svg", width: 220, margin: 1 });
            el.innerHTML = svg;
            return;
        }
    } catch (e) {
        console.error("QR error:", e);
    }

    // fallback متنی اگه کتابخانه لود نشد
    el.innerHTML = `
        <div style="text-align:center;padding:20px;color:#fff;">
            <p>IP: <b dir="ltr">${escapeHtml(appState.lanIp)}</b></p>
            <p>Pair: <b dir="ltr">${escapeHtml(appState.pairCode)}</b></p>
        </div>
    `;
}

// ============================================
// Connect Modal
// ============================================

function openConnectModal(): void {
    const modal = $("connect-modal");
    if (modal) modal.style.display = "flex";
    const err = $("connect-error");
    if (err) err.style.display = "none";
}

function closeConnectModal(): void {
    const modal = $("connect-modal");
    if (modal) modal.style.display = "none";
}

function setupConnectModal(): void {
    $("connect-modal-close")?.addEventListener('click', closeConnectModal);
    $("connect-modal-cancel")?.addEventListener('click', closeConnectModal);
    $("connect-modal-submit")?.addEventListener('click', handleConnectSubmit);
    document.querySelector('.modal-backdrop')?.addEventListener('click', closeConnectModal);
}

async function handleConnectSubmit(): Promise<void> {
    const ip = ($("connect-ip") as HTMLInputElement).value.trim();
    const code = ($("connect-code") as HTMLInputElement).value.trim();
    const errorEl = $("connect-error")!;

    if (!ip) {
        errorEl.textContent = "IP رو وارد کن";
        errorEl.style.display = "block";
        return;
    }
    if (!code || code.length !== 4) {
        errorEl.textContent = "Pair Code باید 4 رقم باشه";
        errorEl.style.display = "block";
        return;
    }

    errorEl.style.display = "none";

    try {
        const token = await invoke<string>("connect_to_pc", {
            pcIp: ip,
            pcPort: 8080,
            pairCode: code,
        });
        appState.conn = { ip, port: 8080, token, pairCode: code };
        showToast("✅ به دستگاه وصل شدیم!", "success");
        closeConnectModal();
        refreshReceiveView();

        if ($("find-device-screen")?.classList.contains('active') && selectedFiles.length > 0) {
            startUpload();
        }
    } catch (e) {
        errorEl.textContent = String(e);
        errorEl.style.display = "block";
    }
}

function disconnectFrom(): void {
    appState.conn = null;
    showToast("از دستگاه قطع شد", "info");
    refreshReceiveView();
}

// ============================================
// Receive Screen (پشتیبانی از PC و گوشی)
// ============================================

async function refreshReceiveView(): Promise<void> {
    const notConnected = $("receive-not-connected");
    const connected = $("receive-connected");

    if (!appState.conn) {
        if (notConnected) notConnected.style.display = "block";
        if (connected) connected.style.display = "none";
        return;
    }

    if (notConnected) notConnected.style.display = "none";
    if (connected) connected.style.display = "block";

    const conn = appState.conn;
    setText("receive-connected-to", `متصل به ${conn.ip}`);

    const listEl = $("shared-files-list")!;
    listEl.innerHTML = `
        <div class="empty-state">
            <div class="empty-icon">⏳</div>
            <p>در حال دریافت لیست...</p>
        </div>
    `;

    try {
        const files = await invoke<SharedFile[]>("fetch_shared_files", {
            pcIp: conn.ip,
            pcPort: conn.port,
            token: conn.token,
        });

        if (files.length === 0) {
            listEl.innerHTML = `
                <div class="empty-state">
                    <div class="empty-icon">📂</div>
                    <p>هیچ فایلی برای دریافت نیست</p>
                </div>
            `;
            return;
        }

        listEl.innerHTML = files.map((f) => `
            <div class="shared-file-item" data-id="${escapeHtml(f.id)}">
                <div class="shared-file-icon">📄</div>
                <div class="shared-file-info">
                    <div class="shared-file-name">${escapeHtml(f.name)}</div>
                    <div class="shared-file-size">${formatBytes(f.size)}</div>
                </div>
                <button class="shared-file-download-btn" data-id="${escapeHtml(f.id)}" data-name="${escapeHtml(f.name)}">
                    ⬇️
                </button>
            </div>
        `).join("");

        listEl.querySelectorAll(".shared-file-download-btn").forEach(btn => {
            btn.addEventListener('click', async () => {
                const id = (btn as HTMLElement).dataset.id!;
                const name = (btn as HTMLElement).dataset.name!;
                await downloadFile(id, name, btn as HTMLButtonElement);
            });
        });
    } catch (e) {
        listEl.innerHTML = `
            <div class="empty-state">
                <div class="empty-icon">❌</div>
                <p>خطا: ${escapeHtml(String(e))}</p>
            </div>
        `;
    }
}

async function downloadFile(id: string, name: string, btn: HTMLButtonElement): Promise<void> {
    if (!appState.conn) return;
    btn.disabled = true;
    btn.textContent = "⏳";

    try {
        const savedPath = await invoke<string>("download_file", {
            pcIp: appState.conn.ip,
            pcPort: appState.conn.port,
            token: appState.conn.token,
            fileId: id,
            fileName: name,
        });
        showToast(`✅ ذخیره شد: ${savedPath}`, "success");
        btn.textContent = "✅";
    } catch (e) {
        showToast(`❌ خطا: ${e}`, "error");
        btn.disabled = false;
        btn.textContent = "⬇️";
    }
}

// ============================================
// Permissions
// ============================================

async function requestBlePermissions(): Promise<void> {
    console.log("Permissions screen opened");
}

async function handleTurnOnBluetooth(): Promise<void> {
    try {
        await invoke("request_enable_bluetooth");
    } catch (e) {
        console.error(e);
    }
}

async function handleTurnOnWifi(): Promise<void> {
    try {
        await invoke("request_enable_wifi");
    } catch (e) {
        console.error(e);
    }
}

async function handleLocationSettings(): Promise<void> {
    try {
        await invoke("open_location_settings");
    } catch (e) {
        console.error(e);
    }
}

function updatePermissionsUI(): void {
    const map: Record<string, string> = {
        location: "perm-location",
        wifi: "perm-wifi",
        bluetooth: "perm-bluetooth",
    };

    for (const [key, elId] of Object.entries(map)) {
        const el = $(elId);
        if (!el) continue;
        if (permissionsState[key as keyof typeof permissionsState]) {
            el.classList.add("granted");
        } else {
            el.classList.remove("granted");
        }
    }

    const nextBtn = $("perm-next-btn") as HTMLButtonElement;
    if (nextBtn) {
        const allOk = permissionsState.location && permissionsState.wifi && permissionsState.bluetooth;
        nextBtn.disabled = !allOk;
    }
}

function markAsOn(perm: keyof typeof permissionsState): void {
    permissionsState[perm] = true;
    updatePermissionsUI();
}

function setupPermissionHandlers(): void {
    document.querySelector('.permission-btn[data-perm="location"]')?.addEventListener("click", () => {
        handleLocationSettings();
        setTimeout(() => markAsOn("location"), 1500);
    });

    document.querySelector('.permission-btn[data-perm="wifi"]')?.addEventListener("click", async () => {
        await handleTurnOnWifi();
        setTimeout(() => markAsOn("wifi"), 1500);
    });

    document.querySelector('.permission-btn[data-perm="bluetooth"]')?.addEventListener("click", async () => {
        await handleTurnOnBluetooth();
        setTimeout(() => markAsOn("bluetooth"), 1500);
    });
}

// ============================================
// Device Scan
// ============================================

async function scanDevices(): Promise<void> {
    const deviceList = $("device-list");
    if (!deviceList) return;

    deviceList.innerHTML = `
        <div class="empty-state">
            <div class="empty-icon">📡</div>
            <p>در حال جستجو...</p>
        </div>
    `;

    try {
        const devices = await invoke<Device[]>("start_device_scan");
        scannedDevices.length = 0;
        scannedDevices.push(...devices);

        if (devices.length === 0) {
            deviceList.innerHTML = `
                <div class="empty-state">
                    <div class="empty-icon">📡</div>
                    <p>هیچ دستگاهی پیدا نشد</p>
                </div>
            `;
            return;
        }

        deviceList.innerHTML = devices.map((device) => {
            const icon = device.type === "desktop" ? "💻" : "📱";
            const typeLabel = device.type === "desktop" ? "کامپیوتر" : "گوشی";
            return `
                <div class="device-item" data-device-id="${device.id}">
                    <div class="device-item-icon">${icon}</div>
                    <div class="device-item-body">
                        <div class="device-item-name">${escapeHtml(device.name)}</div>
                        <div class="device-item-type">${typeLabel} • ${device.rssi} dBm</div>
                    </div>
                </div>
            `;
        }).join("");

        deviceList.querySelectorAll(".device-item").forEach((item) => {
            item.addEventListener("click", () => {
                openConnectModal();
            });
        });
    } catch (e) {
        console.error("خطا در scan:", e);
    }
}

// ============================================
// File Selection
// ============================================

function renderSelectedFiles(): void {
    const container = $("selected-files");
    const countEl = $("files-count");
    const nextBtn = $("files-next-btn") as HTMLButtonElement;

    if (!container) return;
    if (countEl) countEl.textContent = selectedFiles.length.toString();
    if (nextBtn) nextBtn.disabled = selectedFiles.length === 0;

    if (selectedFiles.length === 0) {
        container.innerHTML = "";
        return;
    }

    container.innerHTML = selectedFiles.map((file, index) => `
        <div class="selected-file-item" data-index="${index}">
            <div class="selected-file-icon">${file.icon}</div>
            <div class="selected-file-info">
                <div class="selected-file-name" title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</div>
                <div class="selected-file-size">${formatBytes(file.size)}</div>
            </div>
            <button class="selected-file-remove" data-index="${index}" title="حذف">✕</button>
        </div>
    `).join("");

    container.querySelectorAll(".selected-file-remove").forEach((btn) => {
        btn.addEventListener("click", (e) => {
            e.stopPropagation();
            const idx = parseInt((btn as HTMLElement).dataset.index || "0", 10);
            selectedFiles.splice(idx, 1);
            pendingFiles.splice(idx, 1);
            renderSelectedFiles();
        });
    });
}

async function handleSelectFiles(): Promise<void> {
    const fileInput = $("file-input") as HTMLInputElement;
    if (!fileInput) return;
    fileInput.click();
}

function setupFileInput(): void {
    const fileInput = $("file-input") as HTMLInputElement;
    if (!fileInput) return;

    fileInput.addEventListener("change", async (e) => {
        const files = (e.target as HTMLInputElement).files;
        if (!files) return;

        for (const file of Array.from(files)) {
            const ext = file.name.split('.').pop()?.toLowerCase() || '';
            selectedFiles.push({
                name: file.name,
                path: file.name,
                size: file.size,
                icon: getFileIcon(ext),
            });
            pendingFiles.push(file);
        }

        renderSelectedFiles();
        fileInput.value = "";
    });
}

function getFileIcon(ext: string): string {
    const icons: Record<string, string> = {
        jpg: "🖼️", jpeg: "🖼️", png: "🖼️", gif: "🖼️", webp: "🖼️",
        mp4: "🎬", mkv: "🎬", avi: "🎬", mov: "🎬",
        mp3: "🎵", wav: "🎵", flac: "🎵", m4a: "🎵",
        pdf: "📕", doc: "📘", docx: "📘",
        xls: "📗", xlsx: "📗",
        ppt: "📙", pptx: "📙",
        zip: "📦", rar: "📦", "7z": "📦",
        txt: "📄", md: "📄",
        apk: "📱",
    };
    return icons[ext] || "📄";
}

// ============================================
// Upload
// ============================================

async function startUpload(): Promise<void> {
    if (!appState.conn) {
        openConnectModal();
        return;
    }
    if (pendingFiles.length === 0) {
        showToast("فایلی انتخاب نشده", "error");
        return;
    }

    showScreen("transfer-screen");
    const progressFill = $("progress-fill");
    const progressPercent = $("progress-percent");
    const progressSize = $("progress-size");
    const transferStatus = $("transfer-status");
    const transferDeviceName = $("transfer-device-name");

    if (transferDeviceName) transferDeviceName.textContent = `ارسال به ${appState.conn.ip}`;

    const totalSize = pendingFiles.reduce((a, f) => a + f.size, 0);
    let uploadedSoFar = 0;

    for (const file of pendingFiles) {
        if (transferStatus) transferStatus.textContent = `ارسال: ${file.name}`;

        try {
            const sessionId = await invoke<string>("upload_start", {
                pcIp: appState.conn.ip,
                pcPort: appState.conn.port,
                token: appState.conn.token,
                fileName: file.name,
                fileSize: file.size,
            });

            const CHUNK = 1024 * 1024;
            const arrayBuffer = await file.arrayBuffer();
            const bytes = new Uint8Array(arrayBuffer);

            let offset = 0;
            while (offset < file.size) {
                const end = Math.min(offset + CHUNK, file.size);
                const chunk = Array.from(bytes.slice(offset, end));

                await invoke("upload_chunk", {
                    pcIp: appState.conn.ip,
                    pcPort: appState.conn.port,
                    token: appState.conn.token,
                    sessionId,
                    chunk,
                });

                offset = end;
                const overall = ((uploadedSoFar + offset) / totalSize) * 100;
                if (progressFill) progressFill.style.width = `${overall}%`;
                if (progressPercent) progressPercent.textContent = `${overall.toFixed(0)}%`;
                if (progressSize) progressSize.textContent = `${formatBytes(uploadedSoFar + offset)} / ${formatBytes(totalSize)}`;
            }

            await invoke("upload_complete", {
                pcIp: appState.conn.ip,
                pcPort: appState.conn.port,
                token: appState.conn.token,
                sessionId,
            });

            uploadedSoFar += file.size;
        } catch (e) {
            showToast(`❌ خطا در ${file.name}: ${e}`, "error");
            showScreen("select-files-screen");
            return;
        }
    }

    showToast("✅ همه فایل‌ها ارسال شدن!", "success");
    setTimeout(() => {
        showScreen("landing-screen");
        pendingFiles = [];
        selectedFiles.length = 0;
        renderSelectedFiles();
    }, 1500);
}

// ============================================
// Init
// ============================================

document.addEventListener("DOMContentLoaded", () => {
    console.log("🌐 QuickDrop Mobile loaded");
    showScreen('landing-screen');

    setupWizardNavigation();
    setupPermissionHandlers();
    setupFileInput();
    setupConnectModal();

    setTimeout(async () => {
        try {
            const info = await invoke<InfoResponse>("get_app_info");
            appState.lanIp = info.lan_ip;
            appState.pairCode = info.pair_code;
            setText("local-ip", info.lan_ip);
            setText("pair-code", info.pair_code);
        } catch (e) {
            console.error("خطا در لود اطلاعات:", e);
        }
    }, 100);
});