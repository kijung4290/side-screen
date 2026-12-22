'use strict';
// 보이지 않는 창: 모니터를 캡처해 아이패드로 보낸다
let session = 0;
let stream = null;
let pc = null;
let sender = null;
let frames = null;
let statTimer = null;
let previous = null;
let current = null;   // 지금 캡처 중인 화면 정보
let silentTicks = 0;  // 연결됐는데 장면이 하나도 안 나간 시간(초)

async function capture({ sourceId, width, height, quality }) {
  const next = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: sourceId, maxWidth: width, maxHeight: height, maxFrameRate: 60 } },
  });
  const track = next.getVideoTracks()[0];
  track.contentHint = quality === 'sharp' ? 'detail' : 'motion';
  track.onended = () => { if (stream === next) bridge.report({ session, ended: true }); };
  return next;
}
const stopStream = s => s && s.getTracks().forEach(t => t.stop());

function reset() {
  clearInterval(statTimer);
  if (frames) { clearInterval(frames.timer); frames.video.srcObject = null; frames = null; }
  if (pc) { pc.onconnectionstatechange = null; pc.close(); }
  stopStream(stream);
  pc = sender = stream = previous = null;
}

async function tune(quality) {
  const p = sender.getParameters();
  p.degradationPreference = quality === 'sharp' ? 'maintain-resolution' : 'balanced';
  for (const e of p.encodings) { e.maxBitrate = 30_000_000; e.maxFramerate = 60; e.priority = 'high'; e.networkPriority = 'high'; }
  await sender.setParameters(p);
}

async function start(options) {
  reset();
  session = options.session;
  const mine = session;
  const next = await capture(options);
  if (mine !== session) return stopStream(next);
  stream = next;
  current = options;
  silentTicks = 0;
  const peer = new RTCPeerConnection();
  pc = peer;
  peer.quality = options.quality;
  const channel = peer.createDataChannel('input');
  channel.onmessage = e => { try { bridge.input(JSON.parse(e.data)); } catch (_) { /* 잘못된 입력 */ } };
  const transceiver = peer.addTransceiver(stream.getVideoTracks()[0], { direction: 'sendonly', streams: [stream] });
  sender = transceiver.sender;
  // 아이패드가 하드웨어로 푸는 H.264를 먼저 쓴다
  const codecs = RTCRtpSender.getCapabilities('video').codecs;
  const isH264 = c => c.mimeType === 'video/H264';
  transceiver.setCodecPreferences([...codecs.filter(isH264), ...codecs.filter(c => !isH264(c))]);
  peer.onconnectionstatechange = () => peer === pc && bridge.report({ session: mine, state: peer.connectionState });
  await peer.setLocalDescription(await peer.createOffer());
  await new Promise(resolve => {
    if (peer.iceGatheringState === 'complete') return resolve();
    peer.addEventListener('icegatheringstatechange', () => peer.iceGatheringState === 'complete' && resolve());
    setTimeout(resolve, 1500);
  });
  if (peer !== pc) return;
  bridge.offer({ session: mine, sdp: peer.localDescription.sdp });
  statTimer = setInterval(() => stats(peer, mine), 1000);
}

async function answer({ session: id, sdp }) {
  if (id !== session || !pc || pc.signalingState !== 'have-local-offer') return;
  // 처음부터 충분한 화질로 시작하고, 큰 해상도도 보낼 수 있게 H.264 등급을 올린다
  const tuned = sdp
    .replace(/(profile-level-id=[0-9a-f]{4})[0-9a-f]{2}/gi, '$134')
    .replace(/^(a=fmtp:\d+ .*profile-level-id=.*)$/gim, '$1;x-google-start-bitrate=15000;x-google-min-bitrate=3000;x-google-max-bitrate=30000');
  await pc.setRemoteDescription({ type: 'answer', sdp: tuned });
  await tune(pc.quality);
}

// 회전·글자 크기 변경 때는 연결을 유지한 채 영상만 바꾼다
async function change(options) {
  if (options.session !== session || !stream) return;
  const next = await capture(options);
  if (options.session !== session) return stopStream(next);
  const old = stream;
  stream = next;
  current = options;
  if (sender) { await sender.replaceTrack(next.getVideoTracks()[0]); await tune(options.quality); }
  if (frames) frames.video.srcObject = next;
  stopStream(old);
}

async function stats(peer, id) {
  if (peer !== pc) return;
  const report = await peer.getStats();
  let out = null;
  let rtt = null;
  report.forEach(s => {
    if (s.type === 'outbound-rtp' && s.kind === 'video') out = s;
    if (s.type === 'candidate-pair' && s.nominated && s.currentRoundTripTime != null) rtt = s.currentRoundTripTime;
  });
  if (peer !== pc) return;
  // 멈춘 화면에서는 첫 장면을 놓칠 수 있다. 2초간 하나도 안 나갔으면 다시 캡처한다.
  if (peer.connectionState === 'connected' && !(out && out.framesSent)) {
    if (++silentTicks % 2 === 0 && silentTicks <= 6) await change(current);
    return;
  }
  if (!out) return;
  const mbps = previous ? ((out.bytesSent - previous.bytesSent) * 8) / (out.timestamp - previous.timestamp) / 1000 : 0;
  previous = out;
  bridge.report({
    session: id, fps: out.framesPerSecond || 0, width: out.frameWidth, height: out.frameHeight, mbps,
    rtt: rtt == null ? null : Math.round(rtt * 1000), encoder: out.encoderImplementation, limited: out.qualityLimitationReason,
    encodeMs: out.framesEncoded ? (out.totalEncodeTime / out.framesEncoded) * 1000 : null,
  });
}

function sendFrames(id) {
  if (id !== session || !stream || frames) return;
  clearInterval(statTimer);
  if (pc) { pc.onconnectionstatechange = null; pc.close(); pc = sender = null; }
  const video = document.createElement('video');
  video.muted = true;
  video.srcObject = stream;
  video.play();
  const canvas = document.createElement('canvas');
  const mine = { video, busy: false, sent: 0 };
  frames = mine;
  mine.timer = setInterval(() => {
    if (mine.busy || !video.videoWidth) return;
    mine.busy = true;
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d').drawImage(video, 0, 0);
    canvas.toBlob(async blob => {
      try { if (blob && frames === mine) { bridge.frame(await blob.arrayBuffer()); mine.sent++; } } finally { mine.busy = false; }
    }, 'image/jpeg', 0.72);
  }, 50);
  statTimer = setInterval(() => {
    bridge.report({ session: id, state: 'connected', fps: mine.sent, width: video.videoWidth, height: video.videoHeight, frames: true });
    mine.sent = 0;
  }, 1000);
}

bridge.onCommand(async (name, data) => {
  try {
    if (name === 'start') await start(data);
    else if (name === 'answer') await answer(data);
    else if (name === 'change') await change(data);
    else if (name === 'frames') sendFrames(data.session);
    else if (name === 'stop') { session = 0; reset(); }
  } catch (error) {
    bridge.report({ session: data && data.session, error: `${error.name}: ${error.message}` });
  }
});
// 하드웨어 인코더 조회는 처음에 1초 넘게 걸리므로 연결 전에 미리 해 둔다
(async () => {
  const warm = new RTCPeerConnection();
  try {
    warm.addTransceiver('video', { direction: 'sendonly' });
    await warm.createOffer();
  } catch (_) { /* 연결할 때 다시 한다 */ } finally { warm.close(); }
})();
bridge.ready();
