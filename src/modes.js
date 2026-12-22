'use strict';
// 아이패드 화면 크기에 맞는 가상 모니터 해상도 목록과 고르기

// 아이패드 기종별 화면 크기(포인트, 가로 기준)
const IPAD_POINTS = [
  [1024, 768], [1080, 810], [1112, 834], [1133, 744], [1180, 820],
  [1194, 834], [1210, 834], [1366, 1024], [1376, 1032],
];
// 안드로이드 태블릿(16:10)과 휴대폰(약 20:9). 휴대폰은 작아서 확대한 크기만 쓴다.
const OTHER_MODES = [[1280, 800], [1600, 1000], [1920, 1200], [2560, 1600], [1400, 640], [1760, 800]];
const isPhone = points => Math.min(points.w, points.h) < 500;
// 글자 크기: 배율이 작을수록 글자가 크게 보인다
const SCALES = { large: 1, normal: 1.25, small: 1.5, sharp: 2 };
const even = n => Math.round(n / 2) * 2;

function allModes() {
  const seen = new Map();
  const add = (width, height) => seen.set(`${width}x${height}`, { width, height });
  for (const [w, h] of IPAD_POINTS) {
    for (const scale of Object.values(SCALES)) {
      add(even(w * scale), even(h * scale));
      add(even(h * scale), even(w * scale));
    }
  }
  for (const [w, h] of OTHER_MODES) { add(w, h); add(h, w); }
  add(1920, 1080);
  return [...seen.values()];
}

// 비율이 가장 가까운 것을 먼저, 그다음 크기가 가까운 것을 고른다
function pickMode(points, textSize, available) {
  const scale = (SCALES[textSize] || SCALES.normal) * (isPhone(points) ? 1.5 : 1);
  const width = points.w * scale;
  const height = points.h * scale;
  let best = null;
  let bestScore = Infinity;
  for (const mode of available) {
    const ratio = Math.abs(Math.log((mode.width / mode.height) / (width / height)));
    const area = Math.abs(Math.log((mode.width * mode.height) / (width * height)));
    const score = ratio * 6 + area;
    if (score < bestScore) { best = mode; bestScore = score; }
  }
  return best;
}

// others: 이미 켜진 모니터들의 실제 픽셀 사각형. 바깥쪽 모니터의 세로 가운데에 맞춘다.
function placeBeside(others, size, side) {
  if (!others.length) return { x: 0, y: 0 };
  const edge = side === 'left'
    ? others.reduce((a, b) => (b.x < a.x ? b : a))
    : others.reduce((a, b) => (b.x + b.width > a.x + a.width ? b : a));
  return {
    x: side === 'left' ? edge.x - size.width : edge.x + edge.width,
    y: Math.round(edge.y + (edge.height - size.height) / 2),
  };
}

// 이 앱이 만든 설정 파일이 예전 것이면 새 목록으로 바꿔야 한다. 다른 프로그램의 설정은 건드리지 않는다.
function needsRefresh(current) {
  if (!current.includes('<!-- side-screen -->')) return false;
  const list = text => (text.match(/<resolution>[\s\S]*?<\/resolution>/g) || []).map(r => r.replace(/\s/g, '')).join();
  return list(current) !== list(settingsXml());
}

// 주사율은 g_refresh_rate로만 준다. 해상도마다 또 적으면 목록이 두 배(146개)가 되어 Windows가 모니터를 거절한다.
function settingsXml() {
  const resolutions = allModes().map(m =>
    `        <resolution><width>${m.width}</width><height>${m.height}</height></resolution>`).join('\r\n');
  return `<?xml version='1.0' encoding='utf-8'?>
<!-- side-screen -->
<vdd_settings>
    <monitors><count>1</count></monitors>
    <gpu><friendlyname>default</friendlyname></gpu>
    <global><g_refresh_rate>60</g_refresh_rate></global>
    <resolutions>
${resolutions}
    </resolutions>
    <logging><SendLogsThroughPipe>false</SendLogsThroughPipe><logging>false</logging><debuglogging>false</debuglogging></logging>
    <colour><SDR10bit>false</SDR10bit><HDRPlus>false</HDRPlus><ColourFormat>RGB</ColourFormat></colour>
    <cursor><HardwareCursor>true</HardwareCursor><CursorMaxX>128</CursorMaxX><CursorMaxY>128</CursorMaxY><AlphaCursorSupport>true</AlphaCursorSupport><XorCursorSupportLevel>2</XorCursorSupportLevel></cursor>
</vdd_settings>
`;
}

module.exports = { SCALES, allModes, pickMode, needsRefresh, placeBeside, settingsXml };
