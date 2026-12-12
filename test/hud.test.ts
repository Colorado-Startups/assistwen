// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const PUBLIC_DIR = path.resolve('game/public');

test('sunlit HUD assets exist and startup JS stays under 15 KB uncompressed', () => {
  for (const file of ['index.html', 'styles.css', 'app.js', 'chrono.js', 'glb-viewer.js']) {
    assert.equal(fs.existsSync(path.join(PUBLIC_DIR, file)), true, `Missing ${file}`);
  }
  const appBytes = fs.statSync(path.join(PUBLIC_DIR, 'app.js')).size;
  const chronoBytes = fs.statSync(path.join(PUBLIC_DIR, 'chrono.js')).size;
  assert.ok(appBytes + chronoBytes < 15_360, `Startup JS ${appBytes + chronoBytes} bytes exceeds 15360 byte budget`);
});

test('sunlit HUD enforces CSP, light floor, WCAG toggles, and zero innerHTML sinks', () => {
  const html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(PUBLIC_DIR, 'styles.css'), 'utf8');
  assert.match(html, /Content-Security-Policy/i);
  assert.match(html, /Pause motion/);
  assert.match(html, /Hide Game HUD/);
  assert.match(css, /#ffffff/i);
  assert.match(css, /#001970/i);
  assert.match(css, /data-reduced-motion="true"/);
  assert.match(css, /data-hide-hud="true"/);

  for (const file of fs.readdirSync(PUBLIC_DIR)) {
    const content = fs.readFileSync(path.join(PUBLIC_DIR, file), 'utf8');
    assert.equal(/\binnerHTML\b|\bouterHTML\b|insertAdjacentHTML|document\.write|\beval\(/i.test(content), false, `Unsafe sink in ${file}`);
    assert.equal(/https?:\/\//.test(content), false, `External URL disallowed in strict self CSP (${file})`);
    assert.equal(/\u2014/.test(content), false, `Em dash disallowed in ${file}`);
  }
});

test('chrono.js pure helpers compute 70% cap and detect external recipients', async () => {
  const chrono = await import(pathToFileURL(path.join(PUBLIC_DIR, 'chrono.js')).href);
  const load = chrono.computeLoadPct([
    { startAt: '2026-12-11T10:00:00Z', endAt: '2026-12-11T15:36:00Z', busyStatus: 'busy' },
  ]);
  assert.equal(load.overCap, true);
  assert.equal(load.pct, 70);
  assert.deepEqual(chrono.findExternalRecipients(['a@example.com', 'Alex <b@outside.example.org>'], 'example.com'), [
    'b@outside.example.org',
  ]);
  assert.equal(chrono.formatSlotLabel('2026-12-11T15:15:00Z', '2026-12-11T15:45:00Z'), '15:15 UTC (30m)');
  const open = chrono.deriveOpenSlots(
    [{ startAt: '2026-12-11T15:00:00Z', endAt: '2026-12-11T16:00:00Z', busyStatus: 'busy' }],
    Date.parse('2026-12-11T15:00:00Z'),
  );
  assert.equal(open.length, 3);
  assert.equal(open[0].startAt, '2026-12-11T16:00:00.000Z');
});
