'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { WebSocket } = require('ws');
const { allModes, needsRefresh, pickMode, placeBeside, settingsXml } = require('../src/modes');
const { createPairing } = require('../src/pairing');
const { createInput } = require('../src/input');
const { createServer, isDirectHost, isLanAddress, lanAddresses } = require('../src/server');
const { createSession } = require('../src/session');
const { createGesture, settleSize } = require('../ipad/gesture');

test('해상도: 모두 짝수이고 설정 파일에 전부 들어간다', () => {
  const modes = allModes();
  assert.ok(modes.every(m => m.width % 2 === 0 && m.height % 2 === 0));
  assert.equal(settingsXml().match(/<resolution>/g).length, modes.length);
  // 146개로 늘어나면 Windows가 가상 모니터를 거절한다 (실제 드라이버로 받아들여지는 개수 확인함)
  assert.ok(modes.length <= 90);
  assert.ok(!/<refresh_rate>/.test(settingsXml()));
});
test('해상도: 아이패드 에어 가로·세로와 Safari 주소창이 있는 크기', () => {
  assert.deepEqual(pickMode({ w: 1180, h: 820 }, 'normal', allModes()), { width: 1476, height: 1026 });
  assert.deepEqual(pickMode({ w: 820, h: 1180 }, 'sharp', allModes()), { width: 1640, height: 2360 });
  const m = pickMode({ w: 1180, h: 746 }, 'normal', allModes());
  assert.ok(m.width > m.height);
  assert.equal(pickMode({ w: 1, h: 1 }, 'normal', []), null);
});
test('해상도: 휴대폰과 안드로이드 태블릿은 비율이 맞는 것을 고른다', () => {
  for (const [w, h] of [[844, 390], [390, 844], [915, 412], [1280, 800], [800, 1280]]) {
    const m = pickMode({ w, h }, 'normal', allModes());
    assert.ok(Math.abs(Math.log((m.width / m.height) / (w / h))) < 0.05, `${w}x${h} → ${m.width}x${m.height}`);
  }
});
test('해상도: 우리가 만든 예전 설정만 새로 고친다', () => {
  assert.equal(needsRefresh(settingsXml()), false);
  assert.equal(needsRefresh('<!-- side-screen --><resolution><width>1</width></resolution>'), true);
  assert.equal(needsRefresh('<resolution><width>1</width></resolution>'), false);
});
test('배치: 모니터 두 대일 때 가장 바깥쪽에 붙는다', () => {
  const others = [{ x: 0, y: 0, width: 1920, height: 1200 }, { x: 1920, y: 100, width: 1000, height: 800 }];
  assert.deepEqual(placeBeside(others, { width: 1476, height: 1026 }, 'right'), { x: 2920, y: -13 });
  assert.deepEqual(placeBeside(others, { width: 1000, height: 1000 }, 'left'), { x: -1000, y: 100 });
});

function pairingFixture() {
  let devices = [];
  let time = 0;
  const p = createPairing({ load: () => devices, save: d => { devices = d; }, now: () => time });
  return { p, devices: () => devices, tick: ms => { time += ms; } };
}
test('기기 등록: 번호는 한 번만 쓰이고 비밀값은 해시로만 저장된다', () => {
  const { p, devices } = pairingFixture();
  const { pin } = p.codes();
  const first = p.verify({ code: pin, name: '아이패드' });
  assert.ok(first.ok && first.secret);
  assert.ok(!JSON.stringify(devices()).includes(first.secret));
  assert.equal(p.verify({ secret: first.secret }).ok, true);
  assert.notEqual(p.codes().pin + p.codes().token, pin);
  assert.equal(p.verify({ secret: 'x' }).reason, 'need-code');
});
test('기기 등록: 다섯 번 틀리면 잠기고 번호가 바뀐다', () => {
  const { p, tick } = pairingFixture();
  const before = p.codes().token;
  for (let i = 0; i < 4; i++) assert.equal(p.verify({ code: 'nope' }).reason, 'wrong-code');
  assert.equal(p.verify({ code: 'nope' }).reason, 'locked');
  assert.notEqual(p.codes().token, before);
  assert.equal(p.verify({ code: p.codes().pin }).reason, 'locked');
  tick(30001);
  assert.equal(p.verify({ code: p.codes().pin }).ok, true);
});

function inputFixture(enabled = true) {
  const log = [];
  const api = { MOUSE: { LEFTDOWN: 'LD', LEFTUP: 'LU', RIGHTDOWN: 'RD', RIGHTUP: 'RU', WHEEL: 'W', HWHEEL: 'H' }, moveTo: (x, y) => log.push(`${x},${y}`), typeText: t => log.push(`글:${t}`), pressKey: k => log.push(k), sendMouse: (f, _x, _y, d) => { log.push(d ? `${f}${d}` : f); return true; } };
  return { log, input: createInput({ api, getRect: () => ({ x: 1920, y: 100, width: 1001, height: 501 }), isEnabled: () => enabled }) };
}
test('입력: 비율을 실제 좌표로 바꾸고 범위를 벗어나지 않는다', () => {
  const { log, input } = inputFixture();
  input.handle(['d', 0.5, 0.5]); input.handle(['m', 9, -4]); input.handle(['u']); input.handle(['r', 0, 0]); input.handle(['w', 0, 99999]);
  assert.deepEqual(log, ['2420,350', 'LD', '2920,100', 'LU', '1920,100', 'RD', 'RU', 'W1200']);
});
test('입력: 글자와 줄바꿈, 허용한 키만 보낸다', () => {
  const { log, input } = inputFixture();
  input.handle(['t', '안녕\n하세요\u0007']); input.handle(['k', 'enter']); input.handle(['k', 'win']); input.handle(['t', 5]); input.handle(['t', 'a'.repeat(2001)]);
  assert.deepEqual(log, ['글:안녕', 'enter', '글:하세요 ', 'enter']);
});
test('입력: 잘못된 값과 꺼진 상태는 무시하고, 끊기면 누른 버튼을 뗀다', () => {
  const { log, input } = inputFixture();
  for (const bad of [null, 'd', ['d', 'x', 1], ['d', NaN, 1], { d: 1 }, ['d', 1, 2, 3]]) input.handle(bad);
  assert.deepEqual(log, []);
  input.handle(['d', 0, 0]); input.release(); input.release();
  assert.deepEqual(log, ['1920,100', 'LD', 'LU']);
  const off = inputFixture(false);
  off.input.handle(['d', 0, 0]);
  assert.deepEqual(off.log, []);
});

function gestureFixture() {
  const out = [];
  let fire;
  const g = createGesture({ send: m => out.push(m[0]), toRatio: (x, y) => [x, y], setTimer: f => { fire = f; return 1; }, clearTimer: () => { fire = null; } });
  return { g, out, fire: () => fire() };
}
const P = (x, y) => ({ x, y });
test('손동작: 누르기·끌기·길게 누르기·두 손가락 스크롤', () => {
  let f = gestureFixture();
  f.g.start([P(1, 1)]); f.g.end([]);
  assert.deepEqual(f.out, ['m', 'd', 'u']);
  f = gestureFixture();
  f.g.start([P(1, 1)]); f.g.move([P(50, 1)]); f.g.end([]);
  assert.deepEqual(f.out, ['m', 'd', 'm', 'u']);
  f = gestureFixture();
  f.g.start([P(1, 1)]); f.fire(); f.g.end([]);
  assert.deepEqual(f.out, ['m', 'r']);
  f = gestureFixture();
  f.g.start([P(1, 1)]); f.g.start([P(1, 1), P(9, 9)]); f.g.move([P(1, 20), P(9, 29)]); f.g.end([P(1, 1)]); f.g.end([]);
  assert.deepEqual(f.out, ['m', 'w']);
});

test('화면 크기: 키보드와 주소창은 무시하고, 회전과 꽉 찬 화면만 알린다', () => {
  const known = { w: 1133, h: 700 };
  for (const h of [744, 670, 360]) assert.equal(settleSize(known, { w: 1133, h }), known);
  assert.deepEqual(settleSize(known, { w: 744, h: 1089 }), { w: 744, h: 1089 });
  assert.deepEqual(settleSize(known, { w: 1133, h: 744 }, true), { w: 1133, h: 744 });
});
test('서버: 사설망 주소와 IP 주소로 온 요청만 받는다', () => {
  for (const ok of ['192.168.0.4', '::ffff:10.1.1.1', '172.16.0.1', '127.0.0.1']) assert.ok(isLanAddress(ok), ok);
  for (const no of ['8.8.8.8', '172.32.0.1', '100.68.1.1', '', undefined]) assert.ok(!isLanAddress(no), String(no));
  assert.ok(isDirectHost('192.168.0.4:47110'));
  assert.ok(!isDirectHost('evil.example:47110'));
  const list = lanAddresses({ Tailscale: [{ family: 'IPv4', address: '10.9.9.9' }], 이더넷: [{ family: 'IPv4', address: '10.0.0.2' }], 'Wi-Fi': [{ family: 'IPv4', address: '192.168.0.7' }] });
  assert.deepEqual(list.map(a => a.address), ['192.168.0.7', '10.0.0.2']);
});
test('서버: 등록 전에는 아무것도 못 하고, 다른 사이트의 접속은 끊는다', async t => {
  const { p } = pairingFixture();
  const events = [];
  const server = createServer({ pairing: p, onConnect: () => events.push('connect'), onDisconnect: () => events.push('gone'), onMessage: m => events.push(m.type) });
  const port = await server.listen(0);
  t.after(() => server.close());
  const base = `127.0.0.1:${port}`;
  assert.equal((await fetch(`http://${base}/`)).status, 200);
  assert.equal((await fetch(`http://${base}/../package.json`)).status, 404);
  assert.equal((await fetch(`http://${base}/main.js`)).status, 404);
  const open = origin => new WebSocket(`ws://${base}/ws`, { origin });
  await new Promise(r => open('http://evil.example').on('error', r));
  const ws = open(`http://${base}`);
  const next = () => new Promise(r => ws.once('message', d => r(JSON.parse(d))));
  await new Promise(r => ws.on('open', r));
  ws.send(JSON.stringify({ type: 'input', m: ['d', 0, 0] }));
  ws.send(JSON.stringify({ type: 'hello', w: 1180, h: 820 }));
  assert.equal((await next()).reason, 'need-code');
  assert.deepEqual(events, []);
  ws.send(JSON.stringify({ type: 'hello', w: 1180, h: 820, code: p.codes().pin }));
  assert.equal((await next()).type, 'welcome');
  ws.send(JSON.stringify({ type: 'size', w: 1e9, h: 1 }));
  ws.send(JSON.stringify({ type: 'size', w: 820, h: 1180 }));
  ws.close();
  await new Promise(r => setTimeout(r, 200));
  assert.deepEqual(events, ['connect', 'size', 'gone']);
});

function sessionFixture(failures = 0) {
  const log = [];
  const virtual = { name: 'V', virtual: true, attached: false, mode: null };
  const pc = { name: 'P', primary: true, attached: true, virtual: false, mode: { x: 0, y: 0, width: 1920, height: 1200 } };
  const settings = { mode: 'extend', side: 'right', textSize: 'normal', quality: 'smooth', attached: false };
  const s = createSession({
    win32: {
      findVirtual: () => virtual, listAdapters: () => [pc, virtual], listModes: () => allModes(), currentMode: () => virtual.mode,
      attach: (_n, r) => { if (failures-- > 0) { log.push('거절'); throw new Error('실패'); } virtual.attached = true; virtual.mode = r; log.push(`attach ${r.width}x${r.height}@${r.x}`); },
      detach: () => { virtual.attached = false; virtual.mode = null; log.push('detach'); },
    },
    electronScreen: { getAllDisplays: () => [pc, virtual].filter(a => a.mode).map((a, id) => ({ id, nativeOrigin: a.mode })) },
    desktopCapturer: { getSources: async () => [{ display_id: '0', id: 'screen:0' }, { display_id: '1', id: 'screen:1' }] },
    command: (name, o) => log.push(`${name} ${o.sourceId || ''}`.trim()), getSettings: () => settings,
    saveAttached: a => { settings.attached = a; }, onError: e => log.push(e.message), graceMs: 30, retryMs: 5,
  });
  return { s, log, settings, virtual };
}
test('연결 흐름: 붙이기 → 회전 → 잠깐 끊김 유지 → 떼기', async () => {
  const { s, log } = sessionFixture();
  await s.connect({ w: 1180, h: 820 });
  await s.update({ w: 1180, h: 820 }); // 같은 크기면 아무 일도 없다
  await s.update({ w: 820, h: 1180 });
  s.disconnect();
  await s.connect({ w: 820, h: 1180 }); // 바로 돌아오면 모니터를 다시 만들지 않는다
  s.disconnect();
  await new Promise(r => setTimeout(r, 80));
  assert.deepEqual(log, ['attach 1476x1026@1920', 'start screen:1', 'attach 1026x1476@1920', 'change screen:1', 'stop', 'start screen:1', 'stop', 'detach']);
});
test('연결 흐름: Windows가 거절하면 세 번까지 시도하고, 그래도 안 되면 알린다', async () => {
  const ok = sessionFixture(2);
  await ok.s.connect({ w: 1180, h: 820 });
  assert.deepEqual(ok.log, ['거절', '거절', 'attach 1476x1026@1920', 'start screen:1']);
  const bad = sessionFixture(3);
  await bad.s.connect({ w: 1180, h: 820 });
  assert.deepEqual(bad.log, ['거절', '거절', '거절', '실패']);
});
test('연결 흐름: 모니터가 사라지면 다시 붙이고, 위치만 옮기면 그대로 따른다', async () => {
  const { s, log, virtual } = sessionFixture();
  await s.connect({ w: 1180, h: 820 });
  virtual.mode = { ...virtual.mode, x: -1476 };
  await s.recheck();
  assert.equal(s.rect().x, -1476);
  virtual.attached = false; virtual.mode = null;
  await s.recheck();
  s.releaseNow();
  assert.deepEqual(log, ['attach 1476x1026@1920', 'start screen:1', 'attach 1476x1026@1920', 'change screen:1', 'detach']);
});
test('연결 흐름: 복제 모드에서는 가상 모니터를 건드리지 않는다', async () => {
  const { s, log, settings } = sessionFixture();
  settings.mode = 'mirror';
  await s.connect({ w: 1180, h: 820 });
  s.releaseNow();
  assert.deepEqual(log, ['start screen:0']);
});
