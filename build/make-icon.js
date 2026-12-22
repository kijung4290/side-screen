'use strict';
// 앱 아이콘 만들기: npx electron build/make-icon.js
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256">
<defs><linearGradient id="b" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#6AA6FF"/><stop offset="1" stop-color="#2568CF"/></linearGradient>
<linearGradient id="w" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#D3DBE8"/></linearGradient></defs>
<path d="M60 10h136c34 0 50 17 50 50v138c0 32-18 48-50 48H58c-32 0-48-17-48-48V60c0-33 17-50 50-50z" fill="url(#b)"/>
<path d="M48 62h122c12 0 18 6 18 18v76c0 12-6 18-18 18H48c-12 0-18-6-18-18V80c0-12 6-18 18-18z" fill="url(#w)"/>
<path d="M50 76h118c4 0 6 2 6 6v72c0 4-2 6-6 6H50c-4 0-6-2-6-6V82c0-4 2-6 6-6z" fill="#33415A"/>
<path d="M84 174h50l7 24H77z" fill="#C2CCDC"/>
<path d="M150 104h62c11 0 17 6 17 17v72c0 11-6 17-17 17h-62c-11 0-17-6-17-17v-72c0-11 6-17 17-17z" fill="url(#w)" stroke="#2568CF" stroke-width="7"/>
<path d="M152 118h58c4 0 6 2 6 6v66c0 4-2 6-6 6h-58c-4 0-6-2-6-6v-66c0-4 2-6 6-6z" fill="#F5B82E"/>
<path d="M92 112l74 33-30 9-12 29z" fill="#fff" stroke="#191F28" stroke-width="7" stroke-linejoin="round"/></svg>`;
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false });
  await win.loadURL('about:blank');
  const draw = n => win.webContents.executeJavaScript(`new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = ${n};
      canvas.getContext('2d').drawImage(image, 0, 0, ${n}, ${n});
      resolve(canvas.toDataURL('image/png').split(',')[1]);
    };
    image.onerror = reject;
    image.src = 'data:image/svg+xml,' + encodeURIComponent(${JSON.stringify(svg)});
  })`).then(data => Buffer.from(data, 'base64'));
  const pngs = [];
  for (const n of [16, 32, 48, 64, 256]) pngs.push([n, await draw(n)]);
  fs.writeFileSync(path.join(__dirname, 'icon.png'), await draw(512));
  const head = Buffer.alloc(6 + 16 * pngs.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(pngs.length, 4);
  let offset = head.length;
  pngs.forEach(([n, png], i) => {
    const at = 6 + i * 16;
    head[at] = head[at + 1] = n % 256;
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(png.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  fs.writeFileSync(path.join(__dirname, 'icon.ico'), Buffer.concat([head, ...pngs.map(p => p[1])]));
  app.quit();
});
