'use strict';
const $ = id => document.getElementById(id);
const dark = matchMedia('(prefers-color-scheme: dark)');
const theme = () => $('app').classList.toggle('night-mode', dark.matches);
dark.addEventListener('change', theme);
theme();

function view(s) {
  if (s.serverError || !s.url) return 'offline';
  if (s.client) return 'connected';
  if (!s.driver && s.settings.mode === 'extend') return 'setup';
  return 'waiting';
}

function render(s) {
  if (!s) return;
  const now = view(s);
  for (const id of ['setup', 'waiting', 'connected', 'offline']) $(id).hidden = id !== now;
  const [label, color] = { setup: ['설치 필요', 'yellow'], waiting: ['연결 대기', 'blue'], connected: ['연결됨', 'green'], offline: ['연결 불가', 'red'] }[now];
  $('status').textContent = label;
  $('status').className = `badge badge-${color}`;
  $('notice').hidden = !s.notice;
  if (s.notice) { $('notice').textContent = s.notice.text; $('notice').classList.toggle('error', s.notice.kind === 'error'); }

  $('install').disabled = s.driverBusy;
  $('install').textContent = s.driverBusy ? '설치하고 있어요' : '가상 모니터 설치';
  if (s.qr && $('qr').src !== s.qr) $('qr').src = s.qr;
  $('url').textContent = s.url ? s.url.replace('http://', '') : '';
  $('pin').textContent = s.pin;
  $('known').textContent = s.deviceCount ? '전에 연결한 기기는 홈 화면의 옆화면을 열면 바로 연결돼요.' : '처음 한 번만 확인하면 다음부터는 바로 연결돼요.';
  $('offline-title').textContent = s.serverError ? '옆화면을 시작하지 못했어요' : '네트워크에 연결해 주세요';
  $('offline-text').textContent = s.serverError || 'PC와 아이패드를 같은 와이파이(공유기)에 연결하면 QR 코드가 나타나요.';

  const extended = s.driver && s.settings.mode === 'extend';
  if (s.client) {
    const t = s.client.stats;
    $('device').textContent = `연결된 기기: ${s.client.name}`;
    $('how').textContent = extended ? `마우스를 화면 ${s.settings.side === 'left' ? '왼쪽' : '오른쪽'} 끝으로 밀면 이 기기로 넘어가요.` : '지금 PC 화면을 그대로 보여 주고 있어요.';
    $('pad-label').textContent = s.client.name;
    $('desk').classList.toggle('left', s.settings.side === 'left');
    $('res').textContent = t.width ? `${t.width}×${t.height}` : '–';
    $('fps').textContent = t.fps == null ? '–' : `${Math.round(t.fps)}장`;
    $('rtt').textContent = t.rtt == null ? '–' : `${t.rtt}ms`;
  }
  for (const group of document.querySelectorAll('fieldset[data-key]')) {
    for (const b of group.querySelectorAll('button')) {
      const active = b.dataset.value === s.settings[group.dataset.key];
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    }
  }
  $('touch').checked = s.settings.touch;
  $('autoStart').checked = s.autoStart;
  $('forget').hidden = !s.deviceCount;
  $('refresh').hidden = !s.driver || !s.outdated;
  $('refresh').disabled = s.driverBusy;
  $('uninstall').hidden = !s.driver;
  $('uninstall').disabled = s.driverBusy;
  $('extend').hidden = s.settings.mode === 'extend';
}

function renderUpdate(u) {
  if (!u) return;
  const b = $('update');
  const text = {
    checking: '업데이트 확인 중', downloading: `새 버전 받는 중 ${u.percent}%`, downloaded: `${u.version} 설치하고 다시 시작`,
    latest: `최신 버전 ${u.currentVersion}`, error: '업데이트 다시 확인',
  }[u.phase];
  b.textContent = text || (u.available ? '업데이트 확인' : `개발 버전 ${u.currentVersion}`);
  b.disabled = !u.available || ['checking', 'downloading'].includes(u.phase);
  b.onclick = () => (u.phase === 'downloaded' ? api.update.install() : api.update.check().then(renderUpdate));
}

for (const group of document.querySelectorAll('fieldset[data-key]')) {
  group.addEventListener('click', e => { const b = e.target.closest('button'); if (b) api.set(group.dataset.key, b.dataset.value).then(render); });
}
for (const id of ['touch', 'autoStart']) $(id).addEventListener('change', e => api.set(id, e.target.checked).then(render));
$('refresh').onclick = () => api.driver('install').then(render);
$('install').onclick = () => api.driver('install').then(render);
$('uninstall').onclick = () => { if (confirm('가상 모니터를 제거할까요? 아이패드를 두 번째 모니터로 쓸 수 없게 돼요.')) api.driver('uninstall').then(render); };
$('mirror').onclick = () => api.set('mode', 'mirror').then(render);
$('extend').onclick = () => api.set('mode', 'extend').then(render);
$('disconnect').onclick = () => api.disconnect();
$('forget').onclick = () => { if (confirm('등록한 아이패드를 모두 지울까요? 다음에 연결할 때 QR 코드를 다시 찍어야 해요.')) api.forget().then(render); };
api.onState(render);
api.update.onState(renderUpdate);
api.state().then(render);
api.update.state().then(renderUpdate);
