'use strict';
// 빌드한 앱 안에서 필요한 모듈이 모두 불러와지는지 확인한다: node build/check-packed.js
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const dir = path.resolve('dist/win-unpacked');
const exe = path.join(dir, fs.readdirSync(dir).find(f => f.endsWith('.exe')));
const asar = path.join(dir, 'resources', 'app.asar');
const code = `for (const m of ['node_modules/qrcode','node_modules/electron-updater','src/win32','src/server','src/session','src/driver','src/updater']) require(${JSON.stringify(asar)} + '/' + m);
if (!Array.isArray(require(${JSON.stringify(asar)} + '/src/win32').listAdapters())) process.exit(1);`;
execFileSync(exe, ['-e', code], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'inherit', timeout: 30000 });
for (const f of ['install.ps1', 'MttVDD.cat', 'MttVDD.dll', 'MttVDD.inf']) fs.accessSync(path.join(dir, 'resources', 'driver', f));
console.log('포장된 앱 확인 완료');
