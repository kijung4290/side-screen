'use strict';
// 연결 하나의 흐름: 가상 모니터 붙이기 → 캡처 시작 → 끊기면 모니터 떼기
const { pickMode, placeBeside } = require('./modes');
const wait = ms => new Promise(r => setTimeout(r, ms));

function createSession({ win32, electronScreen, desktopCapturer, command, getSettings, saveAttached, onError, graceMs = 15000, retryMs = 1000 }) {
  let queue = Promise.resolve();
  let id = 0;
  let rect = null;
  let size = null;
  let live = false;
  let graceTimer = null;
  let applied = '';
  // 화면 설정 변경은 겹치면 안 되므로 한 줄로 세워 처리한다
  const run = job => { queue = queue.then(job).catch(error => onError(error)); return queue; };

  const usesVirtual = () => getSettings().mode === 'extend' && Boolean(win32.findVirtual());

  function wanted() {
    const s = getSettings();
    const adapter = usesVirtual() ? win32.findVirtual() : null;
    if (!adapter) return null;
    const mode = pickMode(size, s.textSize, win32.listModes(adapter.name));
    if (!mode) throw new Error('가상 모니터 해상도를 읽지 못했어요. 가상 모니터를 다시 설치해 주세요.');
    const others = win32.listAdapters().filter(a => a.attached && !a.virtual && a.mode).map(a => a.mode);
    return { name: adapter.name, rect: { ...mode, ...placeBeside(others, mode, s.side) } };
  }

  async function prepareDisplay() {
    const target = wanted();
    if (!target) {
      const primary = win32.listAdapters().find(a => a.primary);
      rect = primary.mode;
      return waitForDisplay(rect);
    }
    const now = win32.currentMode(target.name);
    const attached = win32.findVirtual().attached;
    const r = target.rect;
    if (!attached || !now || ['x', 'y', 'width', 'height'].some(k => now[k] !== r[k])) {
      saveAttached(true);
      await attach(target);
    }
    rect = win32.currentMode(target.name) || r;
    return waitForDisplay(rect);
  }

  // 모니터 구성이 바뀌는 중이면 Windows가 잠깐 거절하므로 쉬었다가 다시 시도한다
  async function attach({ name, rect: r }) {
    for (let left = 3; ; left--) {
      try { return win32.attach(name, r); } catch (error) { if (left <= 1 || !live) throw error; }
      await wait(retryMs);
    }
  }

  // Windows가 새 모니터를 알리기까지 조금 걸린다
  async function waitForDisplay(r) {
    for (let i = 0; i < 40; i++) {
      const display = electronScreen.getAllDisplays().find(d => d.nativeOrigin && d.nativeOrigin.x === r.x && d.nativeOrigin.y === r.y);
      if (display) {
        const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
        const source = sources.find(s => s.display_id === String(display.id));
        if (source) return source.id;
      }
      await wait(150);
    }
    throw new Error('붙인 화면을 찾지 못했어요. 다시 연결해 주세요.');
  }

  const options = sourceId => ({ session: id, sourceId, width: rect.width, height: rect.height, quality: getSettings().quality });
  const signature = () => JSON.stringify([size, ...['mode', 'textSize', 'side', 'quality'].map(k => getSettings()[k])]);

  function release() {
    const adapter = win32.findVirtual();
    if (adapter && adapter.attached) {
      // 화면 구성이 바뀌는 순간에는 Windows가 거절할 수 있어 몇 번 더 시도한다
      for (let left = 3; ; left--) {
        try { win32.detach(adapter.name); break; } catch (error) { if (left <= 1) throw error; }
      }
    }
    saveAttached(false);
    rect = null;
  }

  const self = {
    rect: () => rect,
    id: () => id,
    retry: () => self.connect(size),
    connect(nextSize) {
      clearTimeout(graceTimer);
      size = nextSize;
      live = true;
      const mine = ++id;
      return run(async () => {
        if (mine !== id || !live) return;
        applied = signature();
        const sourceId = await prepareDisplay();
        if (mine === id && live) command('start', options(sourceId));
      });
    },
    update(nextSize) {
      if (nextSize) size = nextSize;
      if (!live) return queue;
      return run(async () => {
        if (!live || signature() === applied) return;
        applied = signature();
        if (!usesVirtual()) { const a = win32.findVirtual(); if (a && a.attached && getSettings().attached) release(); }
        const sourceId = await prepareDisplay();
        if (live) command('change', options(sourceId));
      });
    },
    // 절전 해제나 그래픽 드라이버 갱신으로 모니터가 다시 만들어지면 붙이고 다시 캡처한다
    recheck(captureEnded = false) {
      if (!live) return queue;
      return run(async () => {
        if (!live || !rect) return;
        if (usesVirtual()) {
          const { attached, mode } = win32.findVirtual();
          const sameSize = attached && mode && mode.width === rect.width && mode.height === rect.height;
          if (sameSize && !captureEnded) { rect = mode; return; } // 사용자가 위치만 옮긴 경우는 그대로 따른다
        } else if (!captureEnded) return;
        const sourceId = await prepareDisplay();
        if (live) command('change', options(sourceId));
      });
    },
    // 와이파이가 잠깐 끊긴 것이면 창들이 흩어지지 않게 모니터를 잠시 유지한다
    disconnect() {
      live = false;
      command('stop', {});
      clearTimeout(graceTimer);
      graceTimer = setTimeout(() => run(() => { if (!live && getSettings().attached) release(); }), graceMs);
    },
    releaseNow() {
      live = false;
      clearTimeout(graceTimer);
      if (getSettings().attached) release();
    },
  };
  return self;
}
module.exports = { createSession };
