'use strict';
// 기기 등록: QR 토큰이나 6자리 번호로 처음 한 번 확인하고, 그 뒤에는 기기 비밀값으로 연결한다.
const crypto = require('crypto');
const hash = value => crypto.createHash('sha256').update(String(value)).digest('hex');
const same = (a, b) => {
  const x = Buffer.from(hash(a));
  const y = Buffer.from(hash(b));
  return crypto.timingSafeEqual(x, y);
};

function createPairing({ load, save, onCode = () => {}, now = Date.now }) {
  let token;
  let pin;
  let failures = 0;
  let lockedUntil = 0;
  const renew = () => {
    token = crypto.randomBytes(16).toString('base64url');
    pin = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    onCode();
  };
  renew();

  function verify({ secret, code, name }) {
    const devices = load();
    if (typeof secret === 'string' && secret) {
      const id = hash(secret);
      const device = devices.find(d => d.id === id);
      if (device) return { ok: true, device };
    }
    if (typeof code !== 'string' || !code) return { ok: false, reason: 'need-code' };
    if (now() < lockedUntil) return { ok: false, reason: 'locked' };
    if (!same(code, token) && !same(code, pin)) {
      if (++failures >= 5) {
        failures = 0;
        lockedUntil = now() + 30000;
        renew();
        return { ok: false, reason: 'locked' };
      }
      return { ok: false, reason: 'wrong-code' };
    }
    failures = 0;
    const fresh = crypto.randomBytes(24).toString('base64url');
    const device = { id: hash(fresh), name: String(name || '아이패드').slice(0, 40), addedAt: new Date(now()).toISOString() };
    save([...devices, device].slice(-10));
    renew(); // 한 번 쓴 번호는 버린다
    return { ok: true, device, secret: fresh };
  }
  return { verify, codes: () => ({ token, pin }) };
}
module.exports = { createPairing };
