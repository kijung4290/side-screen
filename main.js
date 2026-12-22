'use strict';
const { app, BrowserWindow, Menu, Tray, desktopCapturer, ipcMain, nativeImage, nativeTheme, screen, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const QRCode = require('qrcode');

// 아이패드가 PC로 바로 찾아올 수 있게 연결 후보에 실제 IP를 넣는다
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns');
if (process.env.SIDE_SCREEN_DATA) app.setPath('userData', process.env.SIDE_SCREEN_DATA);

const win32 = require('./src/win32');
const { createInput } = require('./src/input');
const { createPairing } = require('./src/pairing');
const { createServer, lanAddresses } = require('./src/server');
const { createSession } = require('./src/session');
const { modesOutdated, runDriver } = require('./src/driver');
const { startUpdates } = require('./src/updater');

const REPOSITORY = 'kijung4290/side-screen';
const PORT = Number(process.env.SIDE_SCREEN_PORT) || 47110;
const RENDERER = path.join(__dirname, 'renderer', 'index.html');
const ICON = path.join(__dirname, 'build', 'icon.png');
const DEFAULTS = { mode: 'extend', side: 'right', textSize: 'normal', quality: 'smooth', touch: true, attached: false, devices: [] };
const CHOICES = { mode: ['extend', 'mirror'], side: ['left', 'right'], textSize: ['large', 'normal', 'small', 'sharp'], quality: ['smooth', 'sharp'], touch: [true, false] };

let settings = { ...DEFAULTS };
let mainWindow = null;
let captureWindow = null;
let tray = null;
let quitting = false;
let server = null;
let session = null;
let pairing = null;
let input = null;
let driverBusy = false;
let notice = null;
let client = null; // { name, stats }
let serverError = null;

const settingsPath = () => path.join(app.getPath('userData'), 'settings.json');
function loadSettings() {
  try { settings = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(settingsPath(), 'utf8')) }; } catch (_) { /* 첫 실행 */ }
}
function saveSettings(patch) {
  settings = { ...settings, ...patch };
  const temp = `${settingsPath()}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(settings, null, 2));
  fs.renameSync(temp, settingsPath());
}

async function state() {
  const addresses = lanAddresses();
  const { token, pin } = pairing.codes();
  const url = addresses.length ? `http://${addresses[0].address}:${PORT}` : null;
  const { devices, attached, ...options } = settings;
  return {
    version: app.getVersion(), url, pin, notice, serverError, driverBusy, client, settings: options,
    qr: url ? await QRCode.toDataURL(`${url}/#p=${token}`, { margin: 1, width: 360, color: { dark: '#191F28', light: '#FFFFFF' } }) : null,
    driver: Boolean(win32.findVirtual()), outdated: modesOutdated(), autoStart: app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin,
    deviceCount: devices.length, rect: session.rect(),
  };
}
let publishing = false;
let again = false;
async function publish() {
  if (publishing) { again = true; return; }
  publishing = true;
  try {
    do { again = false; const s = await state(); if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('state', s); } while (again);
  } finally { publishing = false; }
}
// 다른 PC에서 난 오류도 원인을 알 수 있게 모니터 구성과 함께 남긴다
function logError(error) {
  try {
    const file = path.join(app.getPath('userData'), 'errors.log');
    if (fs.existsSync(file) && fs.statSync(file).size > 200_000) fs.renameSync(file, `${file}.old`);
    fs.appendFileSync(file, `${new Date().toISOString()} ${app.getVersion()} ${error.message} ${JSON.stringify(error.detail || {})}\n`);
  } catch (_) { /* 기록 실패가 앱을 멈추지 않게 한다 */ }
}
const fail = error => {
  logError(error);
  notice = { kind: 'error', text: error.message };
  if (server) server.send({ type: 'error', text: error.message });
  publish();
};

function lockDown(window) {
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', e => e.preventDefault());
}

function createMainWindow(show) {
  mainWindow = new BrowserWindow({
    width: 980, height: 720, minWidth: 760, minHeight: 560, show: false, title: '옆화면', icon: ICON, autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1B1F27' : '#ECEEF2',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  lockDown(mainWindow);
  mainWindow.loadFile(RENDERER);
  mainWindow.once('ready-to-show', () => show && mainWindow.show());
  mainWindow.on('close', e => { if (!quitting) { e.preventDefault(); mainWindow.hide(); } });
}

let captureReady;
let whenCaptureReady = new Promise(r => { captureReady = r; });
let offerTimer = null;
let retries = 0;
function reloadCapture() {
  whenCaptureReady = new Promise(r => { captureReady = r; });
  captureWindow.reload();
}
// 화면 캡처가 응답하지 않으면 캡처 창을 새로 띄워 다시 시도한다
function watchOffer() {
  clearTimeout(offerTimer);
  offerTimer = setTimeout(() => {
    if (!client) return;
    if (++retries > 2) return fail(new Error('화면 캡처가 시작되지 않아요. 옆화면을 껐다 켠 뒤 다시 연결해 주세요.'));
    reloadCapture();
    session.retry();
  }, 10000);
}
function createCaptureWindow() {
  captureWindow = new BrowserWindow({
    show: false, skipTaskbar: true,
    webPreferences: { preload: path.join(__dirname, 'capture-preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  lockDown(captureWindow);
  captureWindow.webContents.session.setPermissionRequestHandler((wc, permission, done) => done(captureWindow && wc === captureWindow.webContents && ['media', 'display-capture'].includes(permission)));
  captureWindow.webContents.on('render-process-gone', () => { if (!quitting) { reloadCapture(); if (client) session.retry(); } });
  captureWindow.loadFile(path.join(__dirname, 'renderer', 'capture.html'));
}
const command = (name, data) => {
  if (name === 'start') watchOffer();
  return whenCaptureReady.then(() => { if (!captureWindow.isDestroyed()) captureWindow.webContents.send('capture:command', name, data); });
};
const fromCapture = run => (event, data) => { if (captureWindow && event.sender === captureWindow.webContents) run(data); };

ipcMain.on('capture:ready', fromCapture(() => captureReady()));
ipcMain.on('capture:offer', fromCapture(({ session: id, sdp }) => { if (id !== session.id()) return; clearTimeout(offerTimer); retries = 0; server.send({ type: 'offer', sdp }); }));
ipcMain.on('capture:input', fromCapture(message => input.handle(message)));
ipcMain.on('capture:frame', fromCapture(buffer => server.sendFrame(Buffer.from(buffer))));
ipcMain.on('capture:report', fromCapture(report => {
  if (!client || report.session !== session.id()) return;
  if (report.ended) { setTimeout(() => session.recheck(true), 1000); return; }
  if (report.error) { clearTimeout(offerTimer); return fail(new Error(`화면을 보내지 못했어요. ${report.error}`)); }
  client.stats = { ...client.stats, ...report };
  publish();
}));

const fromMain = run => (event, ...args) => {
  const frame = event.senderFrame;
  if (!frame || frame.parent || frame.url !== pathToFileURL(RENDERER).href) return null;
  return run(...args);
};
ipcMain.handle('state', fromMain(state));
ipcMain.handle('set', fromMain(async (key, value) => {
  if (key === 'autoStart') app.setLoginItemSettings({ openAtLogin: value === true, args: ['--hidden'] });
  else if (CHOICES[key] && CHOICES[key].includes(value)) {
    saveSettings({ [key]: value });
    if (key === 'touch') input.release();
    session.update();
  }
  return state();
}));
ipcMain.handle('disconnect', fromMain(() => server.disconnect('user')));
ipcMain.handle('forget', fromMain(() => { saveSettings({ devices: [] }); server.disconnect('user'); return state(); }));
ipcMain.handle('driver', fromMain(async action => {
  if (driverBusy || !['install', 'uninstall'].includes(action)) return state();
  driverBusy = true;
  notice = null;
  publish();
  if (action === 'uninstall') { server.disconnect('user'); session.releaseNow(); }
  const resourceDir = app.isPackaged ? path.join(process.resourcesPath, 'driver') : path.join(__dirname, 'driver');
  const result = await runDriver({ action, resourceDir, appExe: process.execPath, dataDir: app.getPath('userData') });
  driverBusy = false;
  if (result.message) notice = { kind: result.ok ? 'info' : 'error', text: result.message };
  if (result.ok && action === 'install') {
    saveSettings({ mode: 'extend' });
    // Windows는 새 모니터를 바로 켜므로, 아이패드가 없으면 떼어 둔다
    for (let i = 0; i < 20 && !win32.findVirtual(); i++) await new Promise(r => setTimeout(r, 250));
    await new Promise(r => setTimeout(r, 1500));
    const adapter = win32.findVirtual();
    if (adapter && !adapter.attached && !win32.listModes(adapter.name).length && !result.message) {
      notice = { kind: 'error', text: '드라이버는 설치됐지만 가상 모니터가 아직 켜지지 않았어요. PC를 다시 시작해 주세요.' };
    }
    if (client) session.update();
    else if (adapter && adapter.attached) { try { win32.detach(adapter.name); } catch (error) { fail(error); } }
  }
  return state();
}));
ipcMain.handle('open-guide', fromMain(() => shell.openExternal(`https://github.com/${REPOSITORY}#readme`)));

function showMain() { mainWindow.show(); mainWindow.focus(); }
function createTray() {
  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }));
  tray.setToolTip('옆화면');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '옆화면 열기', click: showMain },
    { label: '아이패드 연결 끊기', click: () => server.disconnect('user') },
    { type: 'separator' },
    { label: '종료', click: () => app.quit() },
  ]));
  tray.on('click', showMain);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', showMain);
  app.on('before-quit', () => { quitting = true; });
  app.on('will-quit', () => {
    if (input) input.release();
    try { if (session) session.releaseNow(); } catch (_) { /* 종료를 막지 않는다 */ }
    if (server) server.close();
  });
  app.on('window-all-closed', () => {});
  app.whenReady().then(async () => {
    app.setAppUserModelId('kr.parkjuim.side-screen');
    loadSettings();
    session = createSession({
      win32, electronScreen: screen, desktopCapturer, command, getSettings: () => settings,
      saveAttached: attached => saveSettings({ attached }), onError: fail,
    });
    input = createInput({ api: win32, getRect: () => session.rect(), isEnabled: () => settings.touch });
    pairing = createPairing({ load: () => settings.devices, save: devices => saveSettings({ devices }), onCode: () => setImmediate(publish) });
    server = createServer({
      pairing,
      onConnect({ device, size }) { notice = null; client = { name: device.name, stats: {} }; session.connect(size); publish(); },
      onDisconnect() { clearTimeout(offerTimer); retries = 0; input.release(); client = null; session.disconnect(); publish(); },
      onMessage(m) {
        if (m.type === 'answer' && typeof m.sdp === 'string') command('answer', { session: session.id(), sdp: m.sdp });
        else if (m.type === 'size') session.update({ w: m.w, h: m.h });
        else if (m.type === 'input') input.handle(m.m);
        else if (m.type === 'frames') command('frames', { session: session.id() });
      },
    });
    // 지난번에 비정상 종료됐다면 남아 있는 가상 모니터를 정리한다
    try { session.releaseNow(); } catch (_) { /* 연결할 때 다시 시도 */ }
    let displayTimer = null;
    const displaysChanged = () => { clearTimeout(displayTimer); displayTimer = setTimeout(() => session.recheck(), 1500); };
    for (const event of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(event, displaysChanged);
    createCaptureWindow();
    createMainWindow(!process.argv.includes('--hidden'));
    createTray();
    startUpdates({ repository: REPOSITORY, rendererFile: RENDERER });
    try { await server.listen(PORT); } catch (error) {
      serverError = error.code === 'EADDRINUSE' ? `다른 프로그램이 ${PORT}번 포트를 쓰고 있어요. 그 프로그램을 끄고 옆화면을 다시 켜 주세요.` : `연결을 준비하지 못했어요 (${error.code}).`;
    }
    let known = '';
    setInterval(() => { const now = JSON.stringify([lanAddresses(), Boolean(win32.findVirtual())]); if (now !== known) { known = now; publish(); } }, 5000);
    publish();
  });
}
