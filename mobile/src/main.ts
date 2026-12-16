// QuickDrop Mobile - Frontend Logic (Real BLE Scan + QR + Permissions)

import { invoke } from "@tauri-apps/api/core";
import QRCode from "qrcode";
import { startScan, checkPermissions } from "@mnlphlp/plugin-blec";

// ============================================
// Types
// ============================================

interface InfoResponse { lan_ip: string; pair_code: string; }
interface Device { id: string; name: string; type: "desktop" | "mobile" | "unknown"; rssi: number; ip?: string; pair?: string; }
interface SelectedFile { name: string; path: string; size: number; icon: string; }
interface PcConnection { ip: string; port: number; token: string; pairCode: string; }
interface SharedFile { id: string; name: string; size: number; }

// ============================================
// State
// ============================================

const appState = {
    lanIp: "---.---.---.---",
    pairCode: "----",
    conn: null as PcConnection | null,
};

const selectedFiles: SelectedFile[] = [];
const scannedDevices: Device[] = [];
let pendingFiles: File[] = [];

const permissionsState = { location: false, wifi: false, bluetooth: false };
let nextAfterPermissions: "select-files-screen" | "receive-screen" = "select-files-screen";

// ============================================
// Helpers
// ============================================

function $(id: string): HTMLElement | null { return document.getElementById(id); }
function setText(id: string, text: string) { const el = $(id); if (el) el.textContent = text; }
function formatBytes(bytes: number): string {
    if (!bytes) return "0 B";
    const k = 1024, sizes = ["B", "KB", "MB", "GB"];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + " " + sizes[i];
}
function escapeHtml(t: string): string { const d = document.createElement("div"); d.textContent = t; return d.innerHTML; }
function showToast(msg: string, type: "info" | "success" | "error" = "info") {
    const c = $("toast-container"); if (!c) return;
    const t = document.createElement("div"); t.className = `toast ${type}`; t.textContent = msg;
    c.appendChild(t); setTimeout(() => t.remove(), 3000);
}

function showScreen(id: string) {
    document.querySelectorAll(".screen").forEach(s => s.classList.remove("active"));
    document.getElementById(id)?.classList.add("active");
}

// ============================================
// Navigation
// ============================================

function setupWizardNavigation() {
    document.querySelectorAll(".wizard-back-btn").forEach(btn => {
        btn.addEventListener("click", () => {
            const target = (btn as HTMLElement).dataset.back;
            if (target) showScreen(target + "-screen");
        });
    });

    $("landing-send-btn")?.addEventListener("click", () => {
        nextAfterPermissions = "select-files-screen";
        showScreen("permissions-screen");
    });

    $("landing-receive-btn")?.addEventListener("click", () => {
        nextAfterPermissions = "receive-screen";
        if (!permissionsState.location || !permissionsState.wifi || !permissionsState.bluetooth) {
            showScreen("permissions-screen");
        } else {
            showScreen("receive-screen");
            startReceiveDiscovery();
        }
    });

    $("landing-qr-btn")?.addEventListener("click", () => {
        showScreen("find-device-screen");
        scanDevices();
    });

    $("perm-next-btn")?.addEventListener("click", () => {
        showScreen(nextAfterPermissions);
        if (nextAfterPermissions === "receive-screen") startReceiveDiscovery();
    });

    $("files-next-btn")?.addEventListener("click", () => {
        if (selectedFiles.length === 0) { showToast("فایلی انتخاب نشده", "error"); return; }
        showScreen("find-device-screen");
        scanDevices();
    });

    $("select-files-btn")?.addEventListener("click", () => ($("file-input") as HTMLInputElement)?.click());

    document.querySelectorAll(".discovery-tab").forEach(tab => {
        tab.addEventListener("click", () => {
            const tabId = (tab as HTMLElement).dataset.tab!;
            document.querySelectorAll(".discovery-tab").forEach(t => t.classList.remove("active"));
            tab.classList.add("active");
            document.querySelectorAll(".discovery-panel").forEach(p => p.classList.remove("active"));
            document.getElementById(tabId + "-panel")?.classList.add("active");
            if (tabId === "bluetooth") scanDevices();
            if (tabId === "qr") renderQr();
        });
    });

    $("refresh-devices-btn")?.addEventListener("click", scanDevices);
    $("cancel-transfer-btn")?.addEventListener("click", () => showScreen("landing-screen"));

    $("receive-disconnect-btn")?.addEventListener("click", () => {
        appState.conn = null;
        showToast("قطع شد", "info");
        refreshReceiveView();
    });
}

// ============================================
// QR Code
// ============================================

async function renderQr() {
    const el = $("qr-content"); if (!el) return;
    const payload = JSON.stringify({ ip: appState.lanIp, pair: appState.pairCode, port: 8080 });
    try {
        const svg = await QRCode.toString(payload, { type: "svg", width: 220, margin: 1 });
        el.innerHTML = svg;
    } catch (e) {
        console.error("QR error:", e);
        el.innerHTML = `<div style="color:#000;font-size:12px;text-align:center;">IP: ${appState.lanIp}<br>Pair: ${appState.pairCode}</div>`;
    }
}

// ============================================
// Permissions
// ============================================

async function handleTurnOnBluetooth() { try { await invoke("request_enable_bluetooth"); } catch (e) { console.error(e); } }
async function handleTurnOnWifi() { try { await invoke("request_enable_wifi"); } catch (e) { console.error(e); } }
async function handleLocationSettings() { try { await invoke("open_location_settings"); } catch (e) { console.error(e); } }

function updatePermissionsUI() {
    const map: Record<string, string> = { location: "perm-location", wifi: "perm-wifi", bluetooth: "perm-bluetooth" };
    for (const [key, elId] of Object.entries(map)) {
        const el = $(elId);
        if (el) el.classList.toggle("granted", permissionsState[key as keyof typeof permissionsState]);
    }
    const nextBtn = $("perm-next-btn") as HTMLButtonElement;
    if (nextBtn) {
        nextBtn.disabled = !(permissionsState.location && permissionsState.wifi && permissionsState.bluetooth);
    }
}

function markAsOn(perm: keyof typeof permissionsState) { permissionsState[perm] = true; updatePermissionsUI(); }

function setupPermissionHandlers() {
    document.querySelector('.permission-btn[data-perm="location"]')?.addEventListener("click", () => {
        handleLocationSettings(); setTimeout(() => markAsOn("location"), 1500);
    });
    document.querySelector('.permission-btn[data-perm="wifi"]')?.addEventListener("click", async () => {
        await handleTurnOnWifi(); setTimeout(() => markAsOn("wifi"), 1500);
    });
    document.querySelector('.permission-btn[data-perm="bluetooth"]')?.addEventListener("click", async () => {
        await handleTurnOnBluetooth(); setTimeout(() => markAsOn("bluetooth"), 1500);
    });
}

// ============================================
// BLE Scan (واقعی با tauri-plugin-blec)
// ============================================

async function scanDevices() {
    const deviceList = $("device-list");
    if (!deviceList) return;

    deviceList.innerHTML = `
        <div class="empty-state">
            <div class="empty-icon">📡</div>
            <p>در حال جستجو...</p>
        </div>
    `;

    try {
        await checkPermissions(true);

        await startScan((devices: any[]) => {
            scannedDevices.length = 0;
            scannedDevices.push(...devices.map((d: any) => ({
                id: d.address,
                name: d.name || "دستگاه ناشناس",
                type: "mobile" as const,
                rssi: d.rssi || -100,
            })));
            renderDeviceList(deviceList);
        }, 5000, false);

    } catch (e) {
        console.error("BLE scan error:", e);
        deviceList.innerHTML = `
            <div class="empty-state">
                <div class="empty-icon">❌</div>
                <p>خطا در اسکن: ${escapeHtml(String(e))}</p>
            </div>
        `;
    }
}

function renderDeviceList(deviceList: HTMLElement) {
    if (scannedDevices.length === 0) {
        deviceList.innerHTML = `
            <div class="empty-state">
                <div class="empty-icon">📡</div>
                <p>دستگاهی پیدا نشد</p>
            </div>
        `;
        return;
    }

    deviceList.innerHTML = scannedDevices.map(d => `
        <div class="device-item" data-device-id="${d.id}">
            <div class="device-item-icon">📱</div>
            <div class="device-item-body">
                <div class="device-item-name">${escapeHtml(d.name)}</div>
                <div class="device-item-type">${d.rssi} dBm • ${d.id}</div>
            </div>
        </div>`).join("");

    deviceList.querySelectorAll(".device-item").forEach(item => {
        item.addEventListener("click", async () => {
            const id = (item as HTMLElement).dataset.deviceId!;
            const dev = scannedDevices.find(x => x.id === id);
            if (!dev) return;

            // فعلاً فقط اسم دستگاه رو نشون می‌دیم (IP/Pair از BLE نمیاد)
            showToast(`دستگاه ${dev.name} پیدا شد (${dev.id})`, "info");
        });
    });
}

// ============================================
// Receive Screen
// ============================================

async function startReceiveDiscovery() {
    if (!appState.conn) {
        await scanDevices();
        const listEl = $("shared-files-list");
        if (listEl) listEl.innerHTML = `<div class="empty-state"><div class="empty-icon">🔍</div><p>دستگاه‌های اطراف را انتخاب کن</p></div>`;
    } else {
        refreshReceiveView();
    }
}

async function refreshReceiveView() {
    const notConnected = $("receive-not-connected");
    const connected = $("receive-connected");
    if (!appState.conn) {
        notConnected!.style.display = "block";
        connected!.style.display = "none";
        return;
    }
    notConnected!.style.display = "none";
    connected!.style.display = "block";
    setText("receive-connected-to", `متصل به ${appState.conn.ip}`);

    const listEl = $("shared-files-list")!;
    listEl.innerHTML = `<div class="empty-state"><div class="empty-icon">⏳</div><p>در حال دریافت لیست...</p></div>`;

    try {
        const files = await invoke<SharedFile[]>("fetch_shared_files", {
            pcIp: appState.conn.ip, pcPort: appState.conn.port, token: appState.conn.token
        });

        if (files.length === 0) {
            listEl.innerHTML = `<div class="empty-state"><div class="empty-icon">📂</div><p>فایلی برای دریافت نیست</p></div>`;
            return;
        }

        listEl.innerHTML = files.map(f => `
            <div class="shared-file-item">
                <div class="shared-file-icon">📄</div>
                <div class="shared-file-info">
                    <div class="shared-file-name">${escapeHtml(f.name)}</div>
                    <div class="shared-file-size">${formatBytes(f.size)}</div>
                </div>
                <button class="shared-file-download-btn" data-id="${escapeHtml(f.id)}" data-name="${escapeHtml(f.name)}">⬇️</button>
            </div>`).join("");

        listEl.querySelectorAll(".shared-file-download-btn").forEach(btn => {
            btn.addEventListener("click", async () => {
                const id = (btn as HTMLElement).dataset.id!;
                const name = (btn as HTMLElement).dataset.name!;
                await downloadFile(id, name, btn as HTMLButtonElement);
            });
        });
    } catch (e) {
        listEl.innerHTML = `<div class="empty-state"><div class="empty-icon">❌</div><p>خطا: ${escapeHtml(String(e))}</p></div>`;
    }
}

async function downloadFile(id: string, name: string, btn: HTMLButtonElement) {
    if (!appState.conn) return;
    btn.disabled = true; btn.textContent = "⏳";
    try {
        const saved = await invoke<string>("download_file", {
            pcIp: appState.conn.ip, pcPort: appState.conn.port, token: appState.conn.token,
            fileId: id, fileName: name
        });
        showToast(`✅ ذخیره شد: ${saved}`, "success");
        btn.textContent = "✅";
    } catch (e) {
        showToast(`❌ خطا: ${e}`, "error");
        btn.disabled = false; btn.textContent = "⬇️";
    }
}

// ============================================
// Upload
// ============================================

async function startUpload() {
    if (!appState.conn) { showToast("ابتدا به دستگاه وصل شو", "error"); return; }
    if (pendingFiles.length === 0) { showToast("فایلی انتخاب نشده", "error"); return; }

    showScreen("transfer-screen");
    const pf = $("progress-fill"), pp = $("progress-percent"), ps = $("progress-size");
    const st = $("transfer-status"), dn = $("transfer-device-name");
    if (dn) dn.textContent = `ارسال به ${appState.conn.ip}`;

    const total = pendingFiles.reduce((a, f) => a + f.size, 0);
    let up = 0;

    for (const file of pendingFiles) {
        if (st) st.textContent = `ارسال: ${file.name}`;
        try {
            const sessionId = await invoke<string>("upload_start", {
                pcIp: appState.conn.ip, pcPort: appState.conn.port, token: appState.conn.token,
                fileName: file.name, fileSize: file.size
            });

            const CHUNK = 1024 * 1024;
            const buf = new Uint8Array(await file.arrayBuffer());
            let off = 0;
            while (off < file.size) {
                const end = Math.min(off + CHUNK, file.size);
                const chunk = Array.from(buf.slice(off, end));
                await invoke("upload_chunk", {
                    pcIp: appState.conn.ip, pcPort: appState.conn.port, token: appState.conn.token,
                    sessionId, chunk
                });
                off = end;
                const ov = ((up + off) / total) * 100;
                if (pf) pf.style.width = `${ov}%`;
                if (pp) pp.textContent = `${ov.toFixed(0)}%`;
                if (ps) ps.textContent = `${formatBytes(up + off)} / ${formatBytes(total)}`;
            }

            await invoke("upload_complete", {
                pcIp: appState.conn.ip, pcPort: appState.conn.port, token: appState.conn.token, sessionId
            });
            up += file.size;
        } catch (e) {
            showToast(`❌ خطا در ${file.name}: ${e}`, "error");
            showScreen("select-files-screen");
            return;
        }
    }

    showToast("✅ همه فایل‌ها ارسال شدند!", "success");
    setTimeout(() => { showScreen("landing-screen"); pendingFiles = []; selectedFiles.length = 0; renderSelectedFiles(); }, 1500);
}

// ============================================
// File Selection
// ============================================

function renderSelectedFiles() {
    const c = $("selected-files"), cnt = $("files-count"), next = $("files-next-btn") as HTMLButtonElement;
    if (cnt) cnt.textContent = selectedFiles.length.toString();
    if (next) next.disabled = selectedFiles.length === 0;
    if (!c) return;

    if (selectedFiles.length === 0) { c.innerHTML = ""; return; }

    c.innerHTML = selectedFiles.map((f, i) => `
        <div class="selected-file-item" data-index="${i}">
            <div class="selected-file-icon">${f.icon}</div>
            <div class="selected-file-info">
                <div class="selected-file-name">${escapeHtml(f.name)}</div>
                <div class="selected-file-size">${formatBytes(f.size)}</div>
            </div>
            <button class="selected-file-remove" data-index="${i}">✕</button>
        </div>`).join("");

    c.querySelectorAll(".selected-file-remove").forEach(btn => {
        btn.addEventListener("click", (e) => {
            e.stopPropagation();
            const i = parseInt((btn as HTMLElement).dataset.index || "0", 10);
            selectedFiles.splice(i, 1); pendingFiles.splice(i, 1); renderSelectedFiles();
        });
    });
}

function setupFileInput() {
    const fi = $("file-input") as HTMLInputElement; if (!fi) return;
    fi.addEventListener("change", async (e) => {
        const files = (e.target as HTMLInputElement).files; if (!files) return;
        for (const file of Array.from(files)) {
            const ext = file.name.split(".").pop()?.toLowerCase() || "";
            selectedFiles.push({ name: file.name, path: file.name, size: file.size, icon: getFileIcon(ext) });
            pendingFiles.push(file);
        }
        renderSelectedFiles(); fi.value = "";
    });
}

function getFileIcon(ext: string): string {
    const icons: Record<string, string> = {
        jpg: "🖼️", jpeg: "🖼️", png: "🖼️", gif: "🖼️", webp: "🖼️",
        mp4: "🎬", mkv: "🎬", avi: "🎬", mov: "🎬",
        mp3: "🎵", wav: "🎵", flac: "🎵", m4a: "🎵",
        pdf: "📕", doc: "📘", docx: "📘", xls: "📗", xlsx: "📗",
        ppt: "📙", pptx: "📙", zip: "📦", rar: "📦", "7z": "📦",
        txt: "📄", md: "📄", apk: "📱",
    };
    return icons[ext] || "📄";
}

// ============================================
// Init
// ============================================

document.addEventListener("DOMContentLoaded", () => {
    console.log("🌐 QuickDrop Mobile loaded");
    showScreen("landing-screen");
    setupWizardNavigation();
    setupPermissionHandlers();
    setupFileInput();

    setTimeout(async () => {
        try {
            const info = await invoke<InfoResponse>("get_app_info");
            appState.lanIp = info.lan_ip;
            appState.pairCode = info.pair_code;
            setText("local-ip", info.lan_ip);
            setText("pair-code", info.pair_code);
        } catch (e) { console.error("load info:", e); }
    }, 100);
});