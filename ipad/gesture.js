'use strict';
// 손가락 동작 → 마우스 동작. 한 손가락: 누르기·끌기, 길게: 오른쪽 클릭, 두 손가락: 스크롤
(function (root) {
  const SLOP = 8;          // 이만큼 움직이면 끌기로 본다 (px)
  const LONG_PRESS = 550;  // ms
  function createGesture({ send, toRatio, setTimer = (f, ms) => setTimeout(f, ms), clearTimer = id => clearTimeout(id) }) {
    let mode = 'idle'; // idle | wait | drag | scroll | done
    let start = null;
    let last = null;
    let timer = null;
    const stop = () => { clearTimer(timer); timer = null; };
    const center = t => ({ x: (t[0].x + t[1].x) / 2, y: (t[0].y + t[1].y) / 2 });
    const at = p => toRatio(p.x, p.y);
    return {
      start(touches) {
        if (touches.length === 1 && mode === 'idle') {
          start = touches[0];
          mode = 'wait';
          send(['m', ...at(start)]);
          timer = setTimer(() => { mode = 'done'; send(['r', ...at(start)]); }, LONG_PRESS);
        } else if (touches.length >= 2 && mode !== 'done') {
          stop();
          if (mode === 'drag') send(['u']);
          mode = 'scroll';
          last = center(touches);
        }
      },
      move(touches) {
        if (mode === 'wait') {
          const p = touches[0];
          if (Math.hypot(p.x - start.x, p.y - start.y) < SLOP) return;
          stop();
          mode = 'drag';
          send(['d', ...at(start)]);
          send(['m', ...at(p)]);
        } else if (mode === 'drag') send(['m', ...at(touches[0])]);
        else if (mode === 'scroll' && touches.length >= 2) {
          const c = center(touches);
          send(['w', (last.x - c.x) * 2.5, (c.y - last.y) * 2.5]);
          last = c;
        }
      },
      end(touches) {
        if (touches.length) return;
        stop();
        if (mode === 'wait') { send(['d', ...at(start)]); send(['u']); }
        if (mode === 'drag') send(['u']);
        mode = 'idle';
      },
      cancel() {
        stop();
        if (mode === 'drag') send(['u']);
        mode = 'idle';
      },
    };
  }
  // PC에 알릴 화면 크기. 폭이 그대로면 키보드나 주소창 때문에 높이만 바뀐 것이라 무시한다.
  // 알리면 PC가 가상 모니터 해상도를 바꾸면서 모든 모니터가 깜빡인다.
  function settleSize(known, now, force = false) {
    if (!known || force || Math.abs(now.w - known.w) > 2) return now;
    return known;
  }
  if (typeof module !== 'undefined') module.exports = { createGesture, settleSize };
  else Object.assign(root, { createGesture, settleSize });
})(typeof window === 'undefined' ? globalThis : window);
