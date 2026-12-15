import { invoke } from "@tauri-apps/api/core";
// @ts-ignore
import QRCode from "qrcode";

interface InfoResponse { lan_ip: string; pair_code: string; }
interface Device { id: string; name: string; type: "desktop" | "mobile" | "unknown"; rssi: number; }
interface SelectedFile { name: string; path: string; size: number; icon: string; }
interface PcConnection { ip: string; port: number; token: string; pairCode: string; }
interface SharedFile { id: string; name: string; size: number; }

const appState = {
    lanIp: "---.---.---.---",
    pairCode: "----",
    token: "",
    conn: null as PcConnection | null,
};

const selectedFiles: SelectedFile[] = [];
const scannedDevices: Device[] = [];
let pendingFiles: File[] = [];

function $(id: string) { return document.getElementById(id); }
function setText(id: string, text: string) { const el = $(id); if (el) el.textContent = text; }
function formatBytes(bytes: number) {
    if (!bytes) return '0 B';
    const k = 1024; const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}
function escapeHtml(t: string) { const d = document.createElement('div'); d.textContent = t; return d.innerHTML; }
function showToast(msg: string, type: "info"|"success"|"error"="info") {
    const c = $("toast-container"); if (!c) return;
    const t = document.createElement("div"); t.className = `toast ${type}`; t.textContent = msg;
    c.appendChild(t); setTimeout(()=>t.remove(),3000);
}

function showScreen(id: string) {
    document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
    document.getElementById(id)?.classList.add('active');
}

function setupWizardNavigation() {
    document.querySelectorAll('.wizard-back-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const target = (btn as HTMLElement).dataset.back;
            if (target) showScreen(target + '-screen');
        });
    });

    $("landing-send-btn")?.addEventListener('click', () => showScreen('permissions-screen'));
    $("landing-receive-btn")?.addEventListener('click', () => { showScreen('receive-screen'); refreshReceiveView(); });
    $("landing-qr-btn")?.addEventListener('click', () => { showScreen('find-device-screen'); scanDevices(); });

    $("perm-next-btn")?.addEventListener('click', () => showScreen('select-files-screen'));
    $("files-next-btn")?.addEventListener('click', () => {
        if (!appState.conn) openConnectModal(); else startUpload();
    });

    $("select-files-btn")?.addEventListener('click', () => ($("file-input") as HTMLInputElement)?.click());

    document.querySelectorAll('.discovery-tab').forEach(tab => {
        tab.addEventListener('click', () => {
            const tabId = (tab as HTMLElement).dataset.tab!;
            document.querySelectorAll('.discovery-tab').forEach(t => t.classList.remove('active'));
            tab.classList.add('active');
            document.querySelectorAll('.discovery-panel').forEach(p => p.classList.remove('active'));
            document.getElementById(tabId + '-panel')?.classList.add('active');
            if (tabId === "bluetooth") scanDevices();
            if (tabId === "qr") renderQr();
        });
    });

    $("refresh-devices-btn")?.addEventListener('click', scanDevices);
    $("cancel-transfer-btn")?.addEventListener('click', () => showScreen('landing-screen'));

    $("open-connect-modal-btn")?.addEventListener('click', openConnectModal);
    $("receive-connect-btn")?.addEventListener('click', openConnectModal);
    $("receive-disconnect-btn")?.addEventListener('click', disconnectFrom);
}

function openConnectModal() { const m = $("connect-modal"); if (m) m.style.display = "flex"; const e=$("connect-error"); if (e) e.style.display="none"; }
function closeConnectModal() { const m = $("connect-modal"); if (m) m.style.display = "none"; }
function setupConnectModal() {
    $("connect-modal-close")?.addEventListener('click', closeConnectModal);
    $("connect-modal-cancel")?.addEventListener('click', closeConnectModal);
    $("connect-modal-submit")?.addEventListener('click', handleConnectSubmit);
    document.querySelector('.modal-backdrop')?.addEventListener('click', closeConnectModal);
}

async function handleConnectSubmit() {
    const ip = ($("connect-ip") as HTMLInputElement).value.trim();
    const code = ($("connect-code") as HTMLInputElement).value.trim();
    const err = $("connect-error")!;
    if (!ip) { err.textContent = "IP را وارد کن"; err.style.display = "block"; return; }
    if (code.length !== 4) { err.textContent = "Pair Code باید 4 رقم باشد"; err.style.display = "block"; return; }
    err.style.display = "none";
    try {
        const token = await invoke<string>("connect_to_pc", { pcIp: ip, pcPort: 8080, pairCode: code });
        appState.conn = { ip, port: 8080, token, pairCode: code };
        showToast("✅ به دستگاه وصل شدیم!", "success");
        closeConnectModal();
        refreshReceiveView();
        if ($("find-device-screen")?.classList.contains('active') && selectedFiles.length > 0) startUpload();
    } catch (e) { err.textContent = String(e); err.style.display = "block"; }
}

function disconnectFrom() {
    appState.conn = null;
    showToast("قطع شد", "info");
    refreshReceiveView();
}

async function renderQr() {
    const el = $("qr-content"); if (!el) return;
    const payload = JSON.stringify({ ip: appState.lanIp, pair: appState.pairCode, port: 8080 });
    try {
        const svg = await QRCode.toString(payload, { type: "svg", width: 220, margin: 1 });
        el.innerHTML = svg;
    } catch (e) {
        el.innerHTML = `<div class="empty-state"><p>خطا در ساخت QR</p></div>`;
    }
}

async function refreshReceiveView() {
    const notConn = $("receive-not-connected")!;
    const conn = $("receive-connected")!;
    if (!appState.conn) { notConn.style.display = "block"; conn.style.display = "none"; return; }
    notConn.style.display = "none"; conn.style.display = "block";
    setText("receive-connected-to", `متصل به ${appState.conn.ip}`);
    const listEl = $("shared-files-list")!;
    listEl.innerHTML = `<div class="empty-state"><div class="empty-icon">⏳</div><p>در حال دریافت لیست...</p></div>`;
    try {
        const files = await invoke<SharedFile[]>("fetch_shared_files", {
            pcIp: appState.conn.ip, pcPort: appState.conn.port, token: appState.conn.token
        });
        if (!files.length) { listEl.innerHTML = `<div class="empty-state"><div class="empty-icon">📂</div><p>هیچ فایلی نیست</p></div>`; return; }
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
            btn.addEventListener('click', async () => {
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

function renderSelectedFiles() {
    const c = $("selected-files"); const cnt = $("files-count"); const next = $("files-next-btn") as HTMLButtonElement;
    if (cnt) cnt.textContent = selectedFiles.length.toString();
    if (next) next.disabled = selectedFiles.length === 0;
    if (!c) return;
    if (!selectedFiles.length) { c.innerHTML = ""; return; }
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
        btn.addEventListener('click', (e) => {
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
            const ext = file.name.split('.').pop()?.toLowerCase() || '';
            selectedFiles.push({ name: file.name, path: file.name, size: file.size, icon: "📄" });
            pendingFiles.push(file);
        }
        renderSelectedFiles(); fi.value = "";
    });
}

async function scanDevices() {
    const dl = $("device-list"); if (!dl) return;
    dl.innerHTML = `<div class="empty-state"><div class="empty-icon">📡</div><p>در حال جستجو...</p></div>`;
    try {
        const devices = await invoke<Device[]>("start_device_scan");
        scannedDevices.length = 0; scannedDevices.push(...devices);
        if (!devices.length) { dl.innerHTML = `<div class="empty-state"><div class="empty-icon">📡</div><p>دستگاهی پیدا نشد</p></div>`; return; }
        dl.innerHTML = devices.map(d => `
            <div class="device-item" data-device-id="${d.id}">
                <div class="device-item-icon">${d.type === "desktop" ? "💻" : "📱"}</div>
                <div class="device-item-body">
                    <div class="device-item-name">${escapeHtml(d.name)}</div>
                    <div class="device-item-type">${d.type === "desktop" ? "کامپیوتر" : "گوشی"} • ${d.rssi} dBm</div>
                </div>
            </div>`).join("");
        dl.querySelectorAll(".device-item").forEach(item => {
            item.addEventListener('click', openConnectModal);
        });
    } catch (e) { console.error(e); }
}

async function startUpload() {
    if (!appState.conn) { openConnectModal(); return; }
    if (!pendingFiles.length) { showToast("فایلی انتخاب نشده", "error"); return; }
    showScreen("transfer-screen");
    const pf = $("progress-fill"); const pp = $("progress-percent"); const ps = $("progress-size");
    const st = $("transfer-status"); const dn = $("transfer-device-name");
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
    showToast("✅ همه ارسال شد!", "success");
    setTimeout(() => { showScreen("landing-screen"); pendingFiles=[]; selectedFiles.length=0; renderSelectedFiles(); }, 1500);
}

document.addEventListener("DOMContentLoaded", () => {
    showScreen('landing-screen');
    setupWizardNavigation();
    setupConnectModal();
    setupFileInput();
    setTimeout(async () => {
        try {
            const info = await invoke<InfoResponse>("get_app_info");
            appState.lanIp = info.lan_ip; appState.pairCode = info.pair_code;
            setText("local-ip", info.lan_ip); setText("pair-code", info.pair_code);
        } catch (e) { console.error(e); }
    }, 100);
});