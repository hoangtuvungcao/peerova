// Self-written QR encoder: structure checks always; full decode check with OpenCV when python3 + cv2 exist.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { qrMatrix } from '../public/assets/qr.js';

const URI = 'otpauth://totp/Peerova%3Aowner%40example.com?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Peerova&algorithm=SHA1&digits=6&period=30';

test('qr: version selection and finder patterns', () => {
  for (const [text, version] of [['HELLO', 1], ['x'.repeat(100), 6], [URI, 8], ['y'.repeat(205), 10]]) {
    const m = qrMatrix(text);
    assert.equal(m.length, version * 4 + 17, text.slice(0, 10));
    for (const [ox, oy] of [[0, 0], [m.length - 7, 0], [0, m.length - 7]]) {
      for (let i = 0; i < 7; i++) { assert.equal(m[oy][ox + i], true); assert.equal(m[oy + 6][ox + i], true); }
      assert.equal(m[oy + 1][ox + 1], false); assert.equal(m[oy + 3][ox + 3], true);
    }
    assert.equal(m[m.length - 8][8], true, 'dark module');
  }
  assert.throws(() => qrMatrix('z'.repeat(400)), /too long/);
});

let hasCv2 = false;
try { execFileSync('python3', ['-c', 'import cv2'], { stdio: 'ignore' }); hasCv2 = true; } catch { /* skip */ }

test('qr: decodes back to the input (OpenCV)', { skip: !hasCv2 && 'python3 + cv2 not available' }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'pv-qr-'));
  try {
    const texts = ['HELLO', URI, 'Tiếng Việt '.repeat(8), 'w'.repeat(150), 'y'.repeat(205)];
    texts.forEach((t, k) => {
      const m = qrMatrix(t), sc = 6, q = 4, n = (m.length + 2 * q) * sc;
      const rows = [];
      for (let y = 0; y < n; y++) { const r = []; for (let x = 0; x < n; x++) { const mx = Math.floor(x / sc) - q, my = Math.floor(y / sc) - q; r.push(mx >= 0 && my >= 0 && mx < m.length && my < m.length && m[my][mx] ? 0 : 255); } rows.push(r.join(' ')); }
      writeFileSync(path.join(dir, `q${k}.pgm`), `P2\n${n} ${n}\n255\n${rows.join('\n')}\n`);
    });
    const out = execFileSync('python3', ['-c', `import cv2,sys,json
d=cv2.QRCodeDetector()
print(json.dumps([d.detectAndDecode(cv2.imread(sys.argv[1]+'/q%d.pgm'%k, 0))[0] for k in range(int(sys.argv[2]))]))`, dir, String(texts.length)]).toString();
    assert.deepEqual(JSON.parse(out), texts);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
