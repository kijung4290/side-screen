'use strict';
// 아이패드에서 온 터치와 글자를 PC 입력으로 바꾼다. 좌표는 화면 안 0~1 비율이다.
function createInput({ api, getRect, isEnabled }) {
  const { MOUSE } = api;
  let down = false;
  const clamp = v => Math.min(1, Math.max(0, v));
  const release = () => {
    if (down) api.sendMouse(MOUSE.LEFTUP);
    down = false;
  };
  const move = (x, y) => {
    const r = getRect();
    if (!r) return false;
    api.moveTo(r.x + Math.round(clamp(x) * (r.width - 1)), r.y + Math.round(clamp(y) * (r.height - 1)));
    return true;
  };

  function handle(message) {
    if (!isEnabled()) return release();
    if (!Array.isArray(message) || message.length > 3) return;
    const [type, a = 0, b = 0] = message;
    if (type === 't') {
      if (typeof a !== 'string' || a.length > 2000) return;
      const lines = a.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').split('\n');
      lines.forEach((line, i) => { if (i) api.pressKey('enter'); api.typeText(line); });
      return;
    }
    if (type === 'k') { if (a === 'enter' || a === 'backspace') api.pressKey(a); return; }
    if (!Number.isFinite(a) || !Number.isFinite(b)) return;
    if (type === 'm') move(a, b);
    else if (type === 'd') {
      if (!down && move(a, b)) down = api.sendMouse(MOUSE.LEFTDOWN);
    } else if (type === 'u') release();
    else if (type === 'r') {
      release();
      if (move(a, b)) { api.sendMouse(MOUSE.RIGHTDOWN); api.sendMouse(MOUSE.RIGHTUP); }
    } else if (type === 'w') {
      const limit = v => Math.max(-1200, Math.min(1200, Math.round(v)));
      if (limit(b)) api.sendMouse(MOUSE.WHEEL, 0, 0, limit(b));
      if (limit(a)) api.sendMouse(MOUSE.HWHEEL, 0, 0, limit(a));
    }
  }
  return { handle, release };
}
module.exports = { createInput };
