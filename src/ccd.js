'use strict';
// SetDisplayConfig로 모니터를 붙이고 뗀다. ChangeDisplaySettingsEx가 거절하는 PC에서 쓰는 두 번째 방법.
// 저장된 모니터 설정을 다시 읽지 않고, 지금 켜진 구성에 가상 모니터만 더하거나 뺀다.
const koffi = require('koffi');
const user32 = koffi.load('user32.dll');
const GetDisplayConfigBufferSizes = user32.func('int32_t __stdcall GetDisplayConfigBufferSizes(uint32_t flags, void *paths, void *modes)');
const QueryDisplayConfig = user32.func('int32_t __stdcall QueryDisplayConfig(uint32_t flags, void *pathCount, void *paths, void *modeCount, void *modes, void *topology)');
const DisplayConfigGetDeviceInfo = user32.func('int32_t __stdcall DisplayConfigGetDeviceInfo(void *packet)');
const SetDisplayConfig = user32.func('int32_t __stdcall SetDisplayConfig(uint32_t pathCount, void *paths, uint32_t modeCount, void *modes, uint32_t flags)');

const PATH = 72;
const MODE = 64;
const NONE = 0xFFFFFFFF;
const ALL_PATHS = 1;
const APPLY = 0x80 | 0x20 | 0x200 | 0x400; // 적용 | 넘긴 구성 사용 | 저장 | 필요하면 조정 허용

function query() {
  const pathCount = Buffer.alloc(4);
  const modeCount = Buffer.alloc(4);
  for (let i = 0; i < 3; i++) {
    let code = GetDisplayConfigBufferSizes(ALL_PATHS, pathCount, modeCount);
    if (code) throw new Error(`구성 크기 ${code}`);
    const paths = Buffer.alloc(PATH * pathCount.readUInt32LE());
    const modes = Buffer.alloc(MODE * modeCount.readUInt32LE());
    code = QueryDisplayConfig(ALL_PATHS, pathCount, paths, modeCount, modes, null);
    if (code === 122) continue; // 읽는 사이에 모니터 구성이 바뀌었다
    if (code) throw new Error(`구성 읽기 ${code}`);
    const list = [];
    for (let at = 0; at < pathCount.readUInt32LE() * PATH; at += PATH) list.push(Buffer.from(paths.subarray(at, at + PATH)));
    return { paths: list, modes: modes.subarray(0, modeCount.readUInt32LE() * MODE) };
  }
  throw new Error('구성이 계속 바뀜');
}

function sourceName(path) {
  const packet = Buffer.alloc(84);
  packet.writeUInt32LE(1, 0);
  packet.writeUInt32LE(84, 4);
  path.copy(packet, 8, 0, 12);
  return DisplayConfigGetDeviceInfo(packet) ? '' : packet.toString('utf16le', 20).split('\0')[0];
}
const isActive = path => Boolean(path.readUInt32LE(68) & 1);
const isAvailable = path => path.readUInt32LE(60) !== 0;

// 다른 모니터의 경로와 해상도는 그대로 두고 가상 모니터 경로만 새로 만든다
function withVirtual({ others, virtual, modes }, rect) {
  const path = Buffer.from(virtual);
  path.writeUInt32LE(modes.length / MODE, 12);
  path.writeUInt32LE(NONE, 32); // 신호 방식은 Windows가 고른다
  path.writeUInt32LE(1, 68);
  const mode = Buffer.alloc(MODE);
  mode.writeUInt32LE(1, 0);
  path.copy(mode, 4, 8, 12);
  path.copy(mode, 8, 0, 8);
  mode.writeUInt32LE(rect.width, 16);
  mode.writeUInt32LE(rect.height, 20);
  mode.writeUInt32LE(4, 24); // 32비트 색
  mode.writeInt32LE(rect.x, 28);
  mode.writeInt32LE(rect.y, 32);
  return { paths: [...others, path], modes: Buffer.concat([modes, mode]) };
}

// 노트북은 새 모니터가 생기면 '복제'로 켜는 일이 많다. 복제 중에는 가상 모니터가 노트북 화면의
// 출력에 묶여 자기 경로가 사라지므로, '확장'으로 바꾼 뒤 다시 찾는다.
const EXTEND = 0x80 | 0x04; // 적용 | 확장 구성
function findVirtualPath(name) {
  let now = query();
  let virtual = now.paths.find(p => isAvailable(p) && sourceName(p) === name);
  if (!virtual && SetDisplayConfig(0, null, 0, null, EXTEND) === 0) {
    now = query();
    virtual = now.paths.find(p => isAvailable(p) && sourceName(p) === name);
  }
  return { now, virtual };
}

function apply(name, rect) {
  const { now, virtual } = rect ? findVirtualPath(name) : { now: query() };
  const others = now.paths.filter(p => isActive(p) && sourceName(p) !== name);
  let next = { paths: others, modes: now.modes };
  if (rect) {
    if (!virtual) throw new Error('가상 모니터 경로 없음');
    next = withVirtual({ others, virtual, modes: now.modes }, rect);
  }
  if (!next.paths.length) throw new Error('남는 모니터 없음');
  const code = SetDisplayConfig(next.paths.length, Buffer.concat(next.paths), next.modes.length / MODE, next.modes, APPLY);
  if (code) throw new Error(String(code));
}

module.exports = { apply, withVirtual };
