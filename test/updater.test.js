'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createUpdateTracker, permitsUpdateRequest } = require('../src/updater');

test('업데이트 추적기는 확인·진행률·완료 상태를 순서대로 알리고 중복 진행률을 거른다', () => {
  const events = [];
  const tracker = createUpdateTracker({
    currentVersion: '0.1.0',
    onBroadcast: state => events.push({ phase: state.phase, version: state.version, percent: state.percent, manual: state.manual }),
  });

  assert.equal(tracker.beginCheck(true), true);
  tracker.onAvailable('0.2.0');
  tracker.onProgress(41.6);
  tracker.onProgress(42.1); // 반올림 42 동일 → 중복 알림 생략
  tracker.onProgress(95.4);
  assert.equal(tracker.beginCheck(true), false); // 다운로드 중 재확인 차단
  tracker.onDownloaded('0.2.0');
  assert.equal(tracker.beginCheck(true), false); // 설치 대기 중 재확인 차단

  assert.deepEqual(events, [
    { phase: 'checking', version: null, percent: 0, manual: true },
    { phase: 'downloading', version: '0.2.0', percent: 0, manual: true },
    { phase: 'downloading', version: '0.2.0', percent: 42, manual: true },
    { phase: 'downloading', version: '0.2.0', percent: 95, manual: true },
    { phase: 'downloaded', version: '0.2.0', percent: 100, manual: true },
  ]);
});

test('업데이트 추적기는 비활성(개발 실행) 상태에서 확인을 시작하지 않는다', () => {
  const tracker = createUpdateTracker({ currentVersion: '0.1.0', available: false });
  assert.equal(tracker.getState().available, false);
  assert.equal(tracker.beginCheck(true), false);
});

test('업데이트 요청 필터는 지정 저장소 릴리스의 HTTPS GET/HEAD 요청만 허용한다', () => {
  const repo = 'kijung4290/side-screen';

  assert.equal(permitsUpdateRequest({
    method: 'GET',
    webContentsId: 0,
    url: `https://github.com/${repo}/releases/latest/download/latest.yml`,
  }, repo), true);

  assert.equal(permitsUpdateRequest({
    method: 'HEAD',
    webContentsId: 0,
    url: `https://github.com/${repo}/releases/download/v0.2.0/EnglishVideoTutor-Setup-0.2.0-x64.exe`,
  }, repo), true);

  assert.equal(permitsUpdateRequest({
    method: 'GET',
    webContentsId: 0,
    url: 'https://release-assets.githubusercontent.com/github-production-release-asset/123/setup.exe',
  }, repo), true);

  assert.equal(permitsUpdateRequest({
    method: 'GET',
    webContentsId: 1,
    url: `https://github.com/${repo}/releases/latest/download/latest.yml`,
  }, repo), false);

  assert.equal(permitsUpdateRequest({
    method: 'GET',
    webContentsId: 0,
    url: 'https://github.com/other/repo/releases/latest/download/latest.yml',
  }, repo), false);

  assert.equal(permitsUpdateRequest({
    method: 'GET',
    webContentsId: 0,
    url: `http://github.com/${repo}/releases/latest/download/latest.yml`,
  }, repo), false);
});
