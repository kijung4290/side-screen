'use strict';
// Windows 디스플레이·마우스 API (user32). 구조체는 x64 오프셋을 직접 쓴다.
const koffi = require('koffi');
const ccd = require('./ccd');
const user32 = koffi.load('user32.dll');

const EnumDisplayDevicesW = user32.func('int __stdcall EnumDisplayDevicesW(void *device, uint32_t index, void *info, uint32_t flags)');
const EnumDisplaySettingsW = user32.func('int __stdcall EnumDisplaySettingsW(str16 device, uint32_t mode, _Inout_ void *devmode)');
const ChangeDisplaySettingsExW = user32.func('int32_t __stdcall ChangeDisplaySettingsExW(str16 device, void *devmode, void *hwnd, uint32_t flags, void *param)');
const SendInput = user32.func('uint32_t __stdcall SendInput(uint32_t count, void *inputs, int size)');
const GetSystemMetrics = user32.func('int __stdcall GetSystemMetrics(int index)');

const DEVMODE_SIZE = 220;
const CURRENT = 0xFFFFFFFF;
const ATTACHED = 1;
const PRIMARY = 4;
const DM = { POSITION: 0x20, ORIENTATION: 0x80, BPP: 0x40000, WIDTH: 0x80000, HEIGHT: 0x100000, FREQ: 0x400000 };
const CDS = { UPDATEREGISTRY: 1, NORESET: 0x10000000 };

const wide = (buffer, offset, chars) => buffer.toString('utf16le', offset, offset + chars * 2).split('\0')[0];

function newDevMode() {
  const dm = Buffer.alloc(DEVMODE_SIZE);
  dm.writeUInt16LE(DEVMODE_SIZE, 68);
  return dm;
}

function readMode(dm) {
  return {
    x: dm.readInt32LE(76), y: dm.readInt32LE(80),
    width: dm.readUInt32LE(172), height: dm.readUInt32LE(176), hz: dm.readUInt32LE(184),
  };
}

function currentMode(name) {
  const dm = newDevMode();
  return EnumDisplaySettingsW(name, CURRENT, dm) ? readMode(dm) : null;
}

function listAdapters() {
  const out = [];
  for (let i = 0; i < 64; i++) {
    const dd = Buffer.alloc(840);
    dd.writeUInt32LE(840, 0);
    if (!EnumDisplayDevicesW(null, i, dd, 0)) break;
    const flags = dd.readUInt32LE(324);
    const name = wide(dd, 4, 32);
    const id = wide(dd, 328, 128);
    const label = wide(dd, 68, 128);
    const attached = Boolean(flags & ATTACHED);
    out.push({
      name, label, id, attached,
      primary: Boolean(flags & PRIMARY),
      virtual: /mttvdd/i.test(id) || label === 'Virtual Display Driver',
      mode: attached ? currentMode(name) : null,
    });
  }
  return out;
}

const findVirtual = () => listAdapters().find(a => a.virtual) || null;

function listModes(name) {
  const seen = new Map();
  for (let i = 0; i < 4000; i++) {
    const dm = newDevMode();
    if (!EnumDisplaySettingsW(name, i, dm)) break;
    const { width, height, hz } = readMode(dm);
    const key = `${width}x${height}`;
    // 같은 크기면 60Hz에 가장 가까운 주사율을 남긴다
    if (!seen.has(key) || Math.abs(hz - 60) < Math.abs(seen.get(key).hz - 60)) seen.set(key, { width, height, hz });
  }
  return [...seen.values()];
}

function applyMode(name, rect) {
  const dm = newDevMode();
  let fields = DM.POSITION | DM.WIDTH | DM.HEIGHT;
  if (rect) {
    fields |= DM.BPP | DM.FREQ | DM.ORIENTATION;
    dm.writeInt32LE(rect.x, 76);
    dm.writeInt32LE(rect.y, 80);
    dm.writeUInt32LE(32, 168);
    dm.writeUInt32LE(rect.width, 172);
    dm.writeUInt32LE(rect.height, 176);
    dm.writeUInt32LE(rect.hz || 60, 184);
  }
  dm.writeUInt32LE(fields, 72);
  let step = '등록';
  let code = ChangeDisplaySettingsExW(name, dm, null, CDS.UPDATEREGISTRY | CDS.NORESET, null);
  if (code === 0) { step = '적용'; code = ChangeDisplaySettingsExW(null, null, null, 0, null); }
  // 성공이라고 답하고도 바뀌지 않는 PC가 있어 실제 상태까지 본다
  const attached = () => listAdapters().some(a => a.name === name && a.attached);
  if (code === 0 && attached() === Boolean(rect)) return;
  const first = `${step} ${code}`;
  try { ccd.apply(name, rect); } catch (error) { throw displayError(first, error.message); }
  if (attached() !== Boolean(rect)) throw displayError(first, '바뀌지 않음');
}

const isRemote = () => GetSystemMetrics(0x1000) !== 0;
function displayError(first, second) {
  const hint = isRemote()
    ? '원격 데스크톱으로 접속한 상태에서는 모니터를 붙일 수 없어요. PC 앞에서 직접 로그인해 주세요.'
    : 'PC가 잠겨 있으면 풀고, 그래도 안 되면 PC를 다시 시작해 주세요.';
  const error = new Error(`가상 모니터를 바꾸지 못했어요. ${hint} (코드 ${first} / ${second})`);
  error.detail = { remote: isRemote(), adapters: listAdapters().filter(a => a.attached || a.virtual) };
  return error;
}

const attach = (name, rect) => applyMode(name, rect);
const detach = name => applyMode(name, null); // 크기 0은 '이 모니터 떼기'라는 뜻

const MOUSE = { MOVE: 1, LEFTDOWN: 2, LEFTUP: 4, RIGHTDOWN: 8, RIGHTUP: 0x10, WHEEL: 0x800, HWHEEL: 0x1000, VIRTUALDESK: 0x4000, ABSOLUTE: 0x8000 };

function sendMouse(flags, dx = 0, dy = 0, data = 0) {
  const input = Buffer.alloc(40);
  input.writeInt32LE(dx, 8);
  input.writeInt32LE(dy, 12);
  input.writeInt32LE(data, 16);
  input.writeUInt32LE(flags, 20);
  return SendInput(1, input, 40) === 1;
}

const KEYS = { enter: 0x0D, backspace: 0x08 };
function sendKeys(events) {
  const inputs = Buffer.alloc(40 * events.length);
  events.forEach(({ vk = 0, scan = 0, flags = 0 }, i) => {
    const at = i * 40;
    inputs.writeUInt32LE(1, at);
    inputs.writeUInt16LE(vk, at + 8);
    inputs.writeUInt16LE(scan, at + 10);
    inputs.writeUInt32LE(flags, at + 12);
  });
  return SendInput(events.length, inputs, 40) === events.length;
}
const KEYUP = 2;
const UNICODE = 4;
const pressKey = name => sendKeys([{ vk: KEYS[name] }, { vk: KEYS[name], flags: KEYUP }]);
// 한/영 상태와 상관없이 글자 그대로 넣는다
function typeText(text) {
  const events = [];
  for (let i = 0; i < text.length; i++) {
    const scan = text.charCodeAt(i);
    events.push({ scan, flags: UNICODE }, { scan, flags: UNICODE | KEYUP });
  }
  return !events.length || sendKeys(events);
}

// 실제 픽셀 좌표를 가상 데스크톱 전체 기준 0~65535로 바꿔 보낸다
function moveTo(x, y) {
  const left = GetSystemMetrics(76);
  const top = GetSystemMetrics(77);
  const width = GetSystemMetrics(78);
  const height = GetSystemMetrics(79);
  const nx = Math.ceil(((x - left) * 65536) / width);
  const ny = Math.ceil(((y - top) * 65536) / height);
  return sendMouse(MOUSE.MOVE | MOUSE.ABSOLUTE | MOUSE.VIRTUALDESK, nx, ny);
}

module.exports = { MOUSE, attach, currentMode, detach, findVirtual, listAdapters, listModes, moveTo, pressKey, sendMouse, typeText };
