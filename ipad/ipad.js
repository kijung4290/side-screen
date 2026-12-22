'use strict';
const $ = id => document.getElementById(id);
const video = $('video');
const canvas = $('canvas');
const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const store = {
  get() { try { return localStorage.getItem('secret'); } catch (_) { return null; } },
  set(v) { try { v ? localStorage.setItem('secret', v) : localStorage.removeItem('secret'); } catch (_) { /* 개인 정보 보호 모드 */ } },
};
// 주소 뒤 #p=…는 QR 토큰, #k=…는 등록된 기기 값. 홈 화면에 추가하면 저장 공간이 따로라 주소에도 남겨 둔다.
const params = new URLSearchParams(location.hash.slice(1));
let secret = params.get('k') || store.get();
let code = params.get('p');

let ws = null;
let pc = null;
let channel = null;
let stopped = false;
let fallbackTimer = null;
let usingFrames = false;

function panel(title, text, { form = false, action = null } = {}) {
  $('panel').hidden = false;
  $('tools').hidden = true;
  if (!$('typing').hidden) closeTyping();
  $('title').textContent = title;
  $('text').textContent = text;
  $('pair').hidden = !form;
  $('action').hidden = !action;
  if (action) { $('action').textContent = action.label; $('action').onclick = action.run; }
  $('hint').hidden = standalone;
}
const showStage = () => { $('panel').hidden = true; $('tools').hidden = !$('typing').hidden; };

const size = () => ({ w: Math.round(innerWidth), h: Math.round(innerHeight) });
let known = size(); // PC에 알린 크기. 다시 연결할 때도 이 값을 쓴다
function deviceName() {
  const agent = navigator.userAgent;
  if (/iPhone/.test(agent)) return '아이폰';
  if (/iPad/.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1)) return '아이패드';
  if (/Android/.test(agent)) return /Mobile/.test(agent) ? '안드로이드 휴대폰' : '안드로이드 태블릿';
  return '브라우저';
}
const sendJson = m => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); };

function connect() {
  stopped = false;
  ws = new WebSocket(`ws://${location.host}/ws`);
  ws.binaryType = 'arraybuffer';
  const current = ws;
  ws.onopen = hello;
  ws.onmessage = e => (typeof e.data === 'string' ? receive(JSON.parse(e.data)) : drawFrame(e.data));
  ws.onclose = () => {
    if (current !== ws) return;
    closePeer();
    if (stopped) return;
    panel('PC와 연결이 끊겼어요', 'PC에서 옆화면이 켜져 있고 같은 와이파이인지 확인해 주세요. 자동으로 다시 연결해요.');
    setTimeout(connect, 1500);
  };
}
const hello = () => sendJson({ type: 'hello', secret, code, name: deviceName(), ...known });

function closePeer() {
  clearTimeout(fallbackTimer);
  gesture.cancel();
  if (pc) { pc.onconnectionstatechange = null; pc.close(); }
  pc = null;
  channel = null;
  usingFrames = false;
}

function receive(m) {
  if (m.type === 'welcome') {
    if (m.secret) { secret = m.secret; store.set(secret); }
    code = null;
    history.replaceState(null, '', `#k=${secret}`);
    panel('화면을 준비하고 있어요', 'PC 화면이 잠깐 깜빡일 수 있어요.');
  } else if (m.type === 'pair') {
    const text = {
      'need-code': 'PC의 옆화면 앱에 보이는 번호를 입력해 주세요.',
      'wrong-code': '번호가 달라요. PC 화면의 번호를 다시 확인해 주세요.',
      locked: '여러 번 틀려서 30초 동안 멈췄어요. PC에 새로 나온 번호를 입력해 주세요.',
    }[m.reason];
    code = null;
    panel('PC와 연결해 주세요', text, { form: true });
  } else if (m.type === 'offer') answer(m.sdp).catch(error => { console.warn('WebRTC 실패', error); useFrames(); });
  else if (m.type === 'error') panel('화면을 보내지 못했어요', m.text);
  else if (m.type === 'bye' || m.type === 'replaced') {
    stopped = true;
    closePeer();
    panel(m.type === 'bye' ? '연결을 마쳤어요' : '다른 기기에서 연결했어요', '다시 쓰려면 아래 버튼을 눌러 주세요.', { action: { label: '다시 연결', run: connect } });
  }
}

async function answer(sdp) {
  closePeer();
  if (!window.RTCPeerConnection) return useFrames();
  const peer = new RTCPeerConnection();
  pc = peer;
  fallbackTimer = setTimeout(useFrames, 8000);
  peer.ondatachannel = e => { channel = e.channel; };
  peer.ontrack = e => {
    // 끊김 대비 버퍼를 최소로 줄여 마우스가 늦게 따라오지 않게 한다
    try { e.receiver.jitterBufferTarget = 0; } catch (_) { /* 지원하지 않는 버전 */ }
    if ('playoutDelayHint' in e.receiver) e.receiver.playoutDelayHint = 0;
    video.srcObject = e.streams[0] || new MediaStream([e.track]);
    video.hidden = false;
    canvas.hidden = true;
    play();
  };
  peer.onconnectionstatechange = () => {
    if (peer !== pc) return;
    if (peer.connectionState === 'connected') clearTimeout(fallbackTimer);
    if (peer.connectionState === 'failed') useFrames();
  };
  await peer.setRemoteDescription({ type: 'offer', sdp });
  await peer.setLocalDescription(await peer.createAnswer());
  await gathered(peer);
  if (peer === pc) sendJson({ type: 'answer', sdp: peer.localDescription.sdp });
}
const gathered = peer => new Promise(resolve => {
  if (peer.iceGatheringState === 'complete') return resolve();
  peer.addEventListener('icegatheringstatechange', () => peer.iceGatheringState === 'complete' && resolve());
  setTimeout(resolve, 1200);
});

function play() {
  video.play().then(showStage).catch(() => {
    // 저전력 모드에서는 한 번 눌러야 영상이 시작된다
    panel('준비됐어요', '화면을 켜려면 아래 버튼을 눌러 주세요.', { action: { label: '화면 켜기', run: play } });
  });
}

// WebRTC가 막힌 공유기에서는 사진을 이어 보내는 방식으로 바꾼다
function useFrames() {
  if (usingFrames) return;
  closePeer();
  usingFrames = true;
  sendJson({ type: 'frames' });
}
let drawing = false;
async function drawFrame(data) {
  if (!usingFrames || drawing) return;
  drawing = true;
  try {
    const image = await createImageBitmap(new Blob([data], { type: 'image/jpeg' }));
    if (canvas.width !== image.width || canvas.height !== image.height) { canvas.width = image.width; canvas.height = image.height; }
    canvas.getContext('2d').drawImage(image, 0, 0);
    image.close();
    video.hidden = true;
    canvas.hidden = false;
    showStage();
  } catch (_) { /* 깨진 장면은 건너뛴다 */ } finally { drawing = false; }
}

// ── 터치 ──
function toRatio(x, y) {
  const w = (usingFrames ? canvas.width : video.videoWidth) || innerWidth;
  const h = (usingFrames ? canvas.height : video.videoHeight) || innerHeight;
  const box = $('stage').getBoundingClientRect();
  const scale = Math.min(box.width / w, box.height / h);
  return [(x - box.left - (box.width - w * scale) / 2) / (w * scale), (y - box.top - (box.height - h * scale) / 2) / (h * scale)];
}
function sendInput(m) {
  if (channel && channel.readyState === 'open') channel.send(JSON.stringify(m));
  else sendJson({ type: 'input', m });
}
const gesture = createGesture({
  toRatio,
  send: sendInput,
});
const points = e => [...e.touches].map(t => ({ x: t.clientX, y: t.clientY }));
for (const [event, name] of [['touchstart', 'start'], ['touchmove', 'move'], ['touchend', 'end'], ['touchcancel', 'cancel']]) {
  $('stage').addEventListener(event, e => {
    e.preventDefault();
    if (event === 'touchstart') touchedY = e.touches[0].clientY + lift;
    gesture[name](points(e));
    if (event === 'touchend') liftStage();
  }, { passive: false });
}
for (const event of ['gesturestart', 'contextmenu']) document.addEventListener(event, e => e.preventDefault());

// ── 글자 입력 ──
// 한글은 조합 중에 보내면 깨지므로 입력 줄에서 완성한 글을 한꺼번에 보낸다
let touchedY = Infinity; // 마지막으로 누른 높이. 대개 글을 넣을 채팅창 자리다
let lift = 0;
function liftStage() {
  const view = window.visualViewport;
  const covered = view && !$('typing').hidden ? Math.max(0, fullHeight - view.height) : 0;
  const target = Math.min(touchedY, fullHeight) - (fullHeight - covered) * 0.7;
  lift = covered > 80 ? Math.max(0, Math.min(covered, target)) : 0;
  $('stage').style.transform = lift ? `translateY(${-lift}px)` : '';
  scrollTo(0, 0);
}
let fullHeight = innerHeight;
function closeTyping() {
  $('line').blur();
  $('typing').hidden = true;
  $('keys').setAttribute('aria-expanded', 'false');
  $('tools').hidden = !$('panel').hidden;
  liftStage();
}
function sendLine(enter) {
  const text = $('line').value;
  if (text) sendInput(['t', text]);
  if (enter) sendInput(['k', 'enter']);
  $('line').value = '';
  $('line').focus();
}
$('keys').onclick = () => {
  fullHeight = innerHeight;
  $('typing').hidden = false;
  $('tools').hidden = true;
  $('keys').setAttribute('aria-expanded', 'true');
  $('line').focus();
};
$('hide').onclick = closeTyping;
$('insert').onclick = () => sendLine(false);
$('typing').addEventListener('submit', e => { e.preventDefault(); sendLine(true); });
$('line').addEventListener('keydown', e => {
  if (e.isComposing || e.keyCode === 229) return;
  // 입력 줄이 비어 있을 때의 지우기는 PC에 있는 글을 지운다
  if (e.key === 'Backspace' && !$('line').value) { e.preventDefault(); sendInput(['k', 'backspace']); }
});
if (window.visualViewport) visualViewport.addEventListener('resize', liftStage);

const root = document.documentElement;
const goFull = root.requestFullscreen || root.webkitRequestFullscreen;
$('full').hidden = standalone || !goFull;
$('full').onclick = () => {
  if (document.fullscreenElement || document.webkitFullscreenElement) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
  else Promise.resolve(goFull.call(root)).catch(() => {});
};

// ── 회전·창 크기 ──
let sizeTimer;
let forceSize = false;
addEventListener('resize', () => {
  clearTimeout(sizeTimer);
  sizeTimer = setTimeout(() => {
    const next = settleSize(known, size(), forceSize);
    forceSize = false;
    if (next.w === known.w && next.h === known.h) return;
    known = next;
    sendJson({ type: 'size', ...known });
  }, 400);
});
// 꽉 찬 화면은 직접 고른 것이므로 높이만 바뀌어도 맞춘다
for (const event of ['fullscreenchange', 'webkitfullscreenchange']) {
  document.addEventListener(event, () => { forceSize = true; dispatchEvent(new Event('resize')); });
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && video.srcObject && video.paused && pc) play(); });

$('pair').addEventListener('submit', e => {
  e.preventDefault();
  code = $('code').value.trim();
  $('code').value = '';
  $('code').blur();
  setTimeout(hello, 350); // 키보드가 내려간 뒤의 화면 크기를 보낸다
});
connect();
