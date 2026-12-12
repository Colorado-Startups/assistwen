// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const PUBLIC_DIR = path.resolve('game/public');

test('sunlit HUD assets exist and startup JS stays under 15 KB uncompressed', () => {
  for (const file of [
    'index.html',
    'styles.css',
    'app.js',
    'chrono.js',
    'glb-viewer.js',
    'spire-canvas.js',
    'hud-modals.js',
    'chrono-grid.js',
    'contacts-hub.js',
    'style-quest.js',
    'scroll-drawer.js',
    'demo.js',
  ]) {
    assert.equal(fs.existsSync(path.join(PUBLIC_DIR, file)), true, `Missing ${file}`);
  }
  const appBytes = fs.statSync(path.join(PUBLIC_DIR, 'app.js')).size;
  const chronoBytes = fs.statSync(path.join(PUBLIC_DIR, 'chrono.js')).size;
  assert.ok(appBytes + chronoBytes < 15_360, `Startup JS ${appBytes + chronoBytes} bytes exceeds 15360 byte budget`);
  assert.ok(appBytes + chronoBytes <= 13_800, `Startup JS ${appBytes + chronoBytes} bytes exceeds 13800 byte v2 target`);
});

test('sunlit HUD enforces CSP, light floor, WCAG toggles, Mirror Spire v2 controls, and zero innerHTML sinks', () => {
  const html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(PUBLIC_DIR, 'styles.css'), 'utf8');
  const appJs = fs.readFileSync(path.join(PUBLIC_DIR, 'app.js'), 'utf8');
  const modalsJs = fs.readFileSync(path.join(PUBLIC_DIR, 'hud-modals.js'), 'utf8');

  assert.match(html, /Content-Security-Policy/i);
  assert.match(html, /Pause motion/);
  assert.match(html, /Hide Game HUD/);
  assert.match(html, /High contrast/);
  assert.match(html, /id="toggleContrastBtn"/);
  assert.match(html, /id="comboBanner"/);
  assert.match(html, /id="jokerStrip"/);
  assert.match(html, /id="purityValue"/);
  assert.match(html, /id="attunementValue"/);
  assert.match(html, /id="replyDialog"/);
  assert.match(html, /role="tablist"/);
  for (const tab of ['hand', 'chrono', 'contacts', 'style', 'scrolls']) {
    assert.match(html, new RegExp(`role="tab"[^>]*data-tab="${tab}"`));
  }

  assert.match(css, /#ffffff/i);
  assert.match(css, /#001970/i);
  assert.match(css, /data-reduced-motion="true"/);
  assert.match(css, /data-hide-hud="true"/);
  assert.match(css, /data-high-contrast="true"/);

  assert.match(appJs, /\.\/spire-canvas\.js/);
  assert.match(appJs, /\.\/hud-modals\.js/);
  assert.match(appJs, /\.\/demo\.js/);
  for (const ep of ['spire', 'hand', 'calendar', 'contacts', 'persona', 'deck-purity', 'scrolls', 'approvals']) {
    assert.ok(appJs.includes(ep), `app.js missing bootstrap endpoint ${ep}`);
  }
  for (const arena of ['./chrono-grid.js', './contacts-hub.js', './style-quest.js', './scroll-drawer.js']) {
    assert.ok(modalsJs.includes(arena), `hud-modals.js missing lazy arena import ${arena}`);
  }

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

test('hud-modals.js Voice Gate, Style Attunement, and Balatro combo burst enforce Mirror Spire v2 rules', async () => {
  const modals = await import(pathToFileURL(path.join(PUBLIC_DIR, 'hud-modals.js')).href);

  const okDraft = modals.checkReplyVoice({
    subject: 'Re: Q4 Launch',
    body: 'Confirmed on Q4 Launch. I will send the deck by Thursday.',
    initiatives: ['Q4 Launch'],
  });
  assert.equal(okDraft.ok, true);
  assert.equal(okDraft.sentenceCount, 2);
  assert.ok(okDraft.matchedKeywords.includes('launch'));

  const clicheDraft = modals.checkReplyVoice({
    body: 'Let us circle back to leverage synergy next week.',
  });
  assert.equal(clicheDraft.ok, false);
  assert.ok(clicheDraft.issues.some((i: { code: string }) => i.code === 'corporate_cliche'));

  const dashDraft = modals.checkReplyVoice({
    body: `Looks good${String.fromCharCode(0x2014)}see you Thursday ${String.fromCharCode(0x2013)} at two.`,
  });
  assert.equal(dashDraft.ok, false);
  assert.ok(dashDraft.issues.some((i: { code: string }) => i.code === 'em_dash'));
  assert.ok(dashDraft.issues.some((i: { code: string }) => i.code === 'en_dash'));

  const longDraft = modals.checkReplyVoice({
    body: 'One. Two. Three. Four.',
    maxSentences: 3,
  });
  assert.equal(longDraft.ok, false);
  assert.ok(longDraft.issues.some((i: { code: string }) => i.code === 'sentence_budget'));

  const overCharDraft = modals.checkReplyVoice({
    body: 'a'.repeat(650),
    maxChars: 600,
  });
  assert.equal(overCharDraft.ok, false);
  assert.ok(overCharDraft.issues.some((i: { code: string }) => i.code === 'max_length'));

  assert.equal(modals.computeAttunement(80, true), 83);
  assert.equal(modals.computeAttunement(80, false), 68);

  const state = {
    spire: { clarity_xp: 280, rank_key: 'Dawnlight', streak_days: 1, accuracy_shield: 1, culls_count: 0 },
    ownerDomain: 'example.com',
    hand: [],
    events: [],
    slots: [],
    scrolls: [],
    contacts: [],
    persona: { brevity: 3, warmth: 3, directness: 3, initiatives: [], styleAttunementPct: 80, restDays: [] },
    deckPurityPct: 100,
    noiseSenders: [],
    focusCharters: [],
    jokers: ['dawn_shield', 'vip_beacon', 'chrono_glass'],
    queue: [],
    sel: 0,
    clears: 0,
    chain: 0,
    combo: null as { label: string; chips: number; mult: number; xp: number } | null,
    tab: 'hand' as const,
    recall: null,
    timer: null,
  };
  const undo = modals.burst(state, 'Swift Reply', 30, 1.5, 'reply');
  assert.equal(state.combo?.chips, 40);
  assert.equal(state.combo?.mult, 1.5);
  assert.equal(state.combo?.xp, 60);
  assert.equal(state.spire.clarity_xp, 340);
  assert.equal(state.spire.rank_key, 'Lantern');
  undo();
  assert.equal(state.spire.clarity_xp, 280);
  assert.equal(state.spire.accuracy_shield, 0);
  assert.equal(state.chain, 0);
});
