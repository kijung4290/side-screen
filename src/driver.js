'use strict';
// 가상 모니터 드라이버 설치·제거를 관리자 권한으로 실행한다
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { needsRefresh, settingsXml } = require('./modes');

const MESSAGES = {
  0: '', 3010: '설치했어요. PC를 다시 시작하면 쓸 수 있어요.',
  20: '드라이버 파일이 원본과 달라 설치를 멈췄어요. 앱을 다시 설치해 주세요.',
  21: '가상 모니터 장치를 만들지 못했어요.',
  22: '드라이버를 설치하지 못했어요. Windows가 묻는 창에서 [설치]를 눌러야 해요.',
  24: '가상 모니터를 다시 시작하지 못했어요. PC를 다시 시작해 주세요.',
  1223: '관리자 권한 확인을 취소했어요.',
};
const quote = v => `'${String(v).replace(/'/g, "''")}'`;

function runDriver({ action, resourceDir, appExe, dataDir }) {
  const settingsFile = path.join(dataDir, 'vdd_settings.xml');
  fs.writeFileSync(settingsFile, settingsXml(), 'utf8');
  const inner = `& ${quote(path.join(resourceDir, 'install.ps1'))} -Action ${action} -SettingsFile ${quote(settingsFile)} -AppExe ${quote(appExe)}; exit $LASTEXITCODE`;
  const encoded = Buffer.from(inner, 'utf16le').toString('base64');
  const outer = `try { $p = Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand','${encoded}'; exit $p.ExitCode } catch { exit 1223 }`;
  return new Promise(resolve => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(outer, 'utf16le').toString('base64')], { windowsHide: true, stdio: 'ignore' });
    child.on('error', () => resolve({ ok: false, message: 'PowerShell을 실행하지 못했어요.' }));
    child.on('exit', code => resolve({
      ok: code === 0 || code === 3010,
      message: MESSAGES[code] ?? `작업하지 못했어요 (코드 ${code}). 기록: C:\\ProgramData\\SideScreen-driver.log`,
    }));
  });
}
// 앱이 업데이트되어 해상도 목록이 바뀌었는지 확인한다. 적용은 설치 스크립트가 관리자 권한으로 장치를 다시 시작해서 한다.
// 드라이버의 RELOAD_DRIVER 명령은 드라이버를 비정상 종료시키고, 다섯 번이면 장치가 꺼지므로 쓰지 않는다.
const SETTINGS = 'C:\\VirtualDisplayDriver\\vdd_settings.xml';
function modesOutdated(file = SETTINGS) {
  try { return needsRefresh(fs.readFileSync(file, 'utf8')); } catch (_) { return false; }
}
module.exports = { modesOutdated, runDriver };
