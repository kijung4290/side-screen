'use strict';
// 자동 업데이트 — GitHub Releases(generic provider)에서 최신 설치본을 확인·다운로드·검증 후 설치한다.
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const ASSET_HOSTS = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com']);

function permitsUpdateRequest(details, repository) {
  if (!details || !['GET', 'HEAD'].includes(details.method) || details.webContentsId > 0) return false;
  let url;
  try {
    url = new URL(details.url);
  } catch (_) {
    return false;
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return false;
  if (ASSET_HOSTS.has(url.hostname)) return url.pathname.startsWith('/github-production-release-asset');
  return url.hostname === 'github.com' && url.pathname.startsWith(`/${repository}/releases/`);
}

function createUpdateTracker({ currentVersion, available = true, onBroadcast }) {
  let state = {
    available: Boolean(available),
    phase: 'idle',
    currentVersion,
    version: null,
    percent: 0,
    manual: false,
    errorCode: null,
  };
  let lastPercent = -1;

  const set = patch => {
    state = { ...state, ...patch };
    if (onBroadcast) onBroadcast({ ...state });
    return state;
  };

  return {
    getState: () => ({ ...state }),
    beginCheck(manual = false) {
      if (!state.available || state.phase === 'downloading' || state.phase === 'downloaded') return false;
      lastPercent = -1;
      set({ phase: 'checking', manual: Boolean(manual), errorCode: null });
      return true;
    },
    onAvailable(version) {
      lastPercent = 0;
      set({ phase: 'downloading', version: version || null, percent: 0, errorCode: null });
    },
    onProgress(percent) {
      const clamped = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
      if (state.phase === 'downloading' && clamped === lastPercent) return;
      lastPercent = clamped;
      set({ phase: 'downloading', percent: clamped, errorCode: null });
    },
    onDownloaded(version) {
      lastPercent = 100;
      set({ phase: 'downloaded', version: version || state.version, percent: 100, errorCode: null });
    },
    onNotAvailable(version) {
      set({ phase: 'latest', version: version || currentVersion, percent: 0, errorCode: null });
    },
    onError(errorCode) {
      set({ phase: 'error', errorCode: String(errorCode || 'Error') });
    },
  };
}

function startUpdates({ repository, rendererFile }) {
  const { app, ipcMain, session } = require('electron');
  const { webContents } = require('electron');
  const available = Boolean(app.isPackaged);
  const logPath = path.join(app.getPath('userData'), 'updates.log');
  const expectedUrl = pathToFileURL(rendererFile).href;

  const record = message => {
    try {
      fs.appendFileSync(logPath, `${new Date().toISOString()} ${message}\n`, 'utf8');
    } catch (_) {
      // 로그 기록 오류가 화면 연결을 막지 않게 한다
    }
  };

  const isMainFrame = event => event.senderFrame && event.senderFrame.url === expectedUrl && !event.senderFrame.parent;
  const broadcast = next => {
    for (const wc of webContents.getAllWebContents()) {
      if (!wc.isDestroyed() && wc.getURL() === expectedUrl) {
        wc.send('update:state', next);
      }
    }
  };

  const tracker = createUpdateTracker({ currentVersion: app.getVersion(), available, onBroadcast: broadcast });
  let updater = null;
  let checking = false;
  let endedByWindows = false;

  const runCheck = (manual = false) => {
    if (!available || !updater || checking) return Promise.resolve(tracker.getState());
    if (!tracker.beginCheck(manual)) return Promise.resolve(tracker.getState());
    checking = true;
    return updater.checkForUpdates().catch(() => null).finally(() => {
      checking = false;
    }).then(() => tracker.getState());
  };

  ipcMain.handle('update:state', event => {
    if (!isMainFrame(event)) return null;
    return tracker.getState();
  });
  ipcMain.handle('update:check', event => {
    if (!isMainFrame(event)) return null;
    if (!available) return tracker.getState();
    record('수동 업데이트 확인 요청');
    return runCheck(true);
  });
  ipcMain.handle('update:install', event => {
    if (!isMainFrame(event)) return false;
    if (!available || !updater || tracker.getState().phase !== 'downloaded') return false;
    record(`새 버전 ${tracker.getState().version || ''} 즉시 설치를 위해 재시작`);
    setImmediate(() => updater.quitAndInstall(true, true));
    return true;
  });

  if (!available) return tracker;

  app.on('browser-window-created', (_e, browserWindow) => {
    browserWindow.on('query-session-end', () => {
      endedByWindows = true;
      if (updater) updater.autoInstallOnAppQuit = false;
    });
  });

  try {
    const { NsisUpdater } = require('electron-updater');
    const updateSession = session.fromPartition('electron-updater', { cache: false });
    const allowIfReleaseRequest = (details, callback) => callback({ cancel: !permitsUpdateRequest(details, repository) });
    updateSession.webRequest.onBeforeRequest(allowIfReleaseRequest);
    updateSession.webRequest.onBeforeSendHeaders(allowIfReleaseRequest);

    updater = new NsisUpdater({
      provider: 'generic',
      url: `https://github.com/${repository}/releases/latest/download/`,
    });
    updater.logger = null;
    updater.autoDownload = true;
    updater.autoInstallOnAppQuit = !endedByWindows;
    updater.allowPrerelease = false;
    updater.allowDowngrade = false;
    updater.disableWebInstaller = true;
    updater.disableDifferentialDownload = true;

    updater.on('update-not-available', info => {
      const version = info && info.version;
      record(`최신 버전 ${version || app.getVersion()}`);
      tracker.onNotAvailable(version);
    });
    updater.on('update-available', info => {
      const version = info && info.version;
      record(`새 버전 ${version || ''} 다운로드 시작`);
      tracker.onAvailable(version);
    });
    updater.on('download-progress', progress => {
      tracker.onProgress(progress && progress.percent != null ? progress.percent : 0);
    });
    updater.on('update-downloaded', info => {
      const version = info && info.version;
      record(`새 버전 ${version || ''} 다운로드·검증 완료. 종료 시 설치하거나 지금 재시작하여 설치할 수 있어요.`);
      tracker.onDownloaded(version);
    });
    updater.on('error', error => {
      const code = (error && (error.code || error.name)) || 'Error';
      record(`업데이트 오류 ${code}`);
      tracker.onError(code);
    });

    const scheduledCheck = () => { void runCheck(false); };
    record(`앱 ${app.getVersion()} 업데이트 확인 시작`);
    setTimeout(scheduledCheck, 3000).unref();
    setInterval(scheduledCheck, 4 * 60 * 60 * 1000).unref();
  } catch (error) {
    const code = (error && (error.code || error.name)) || 'Error';
    record(`업데이트 준비 오류 ${code}`);
    tracker.onError(code);
  }

  return tracker;
}

module.exports = { createUpdateTracker, permitsUpdateRequest, startUpdates };
