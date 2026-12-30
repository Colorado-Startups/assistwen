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
  const canvasJs = fs.readFileSync(path.join(PUBLIC_DIR, 'spire-canvas.js'), 'utf8');
  const glbJs = fs.readFileSync(path.join(PUBLIC_DIR, 'glb-viewer.js'), 'utf8');

  assert.match(html, /<meta\s+name="description"\s+content="[^"]{20,}"/i);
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
  assert.match(html, /id="replySubjectInput"/);
  assert.match(html, /id="workspaceBars"/);
  assert.match(html, /id="hudToast"/);
  assert.match(html, /id="filterBar"/);
  assert.match(html, /role="tablist"/);
  for (const tab of ['hand', 'chrono', 'contacts', 'style', 'scrolls']) {
    assert.match(html, new RegExp(`role="tab"[^>]*data-tab="${tab}"`));
  }

  // Recall bar sits outside #spireRibbon and #handArena so it remains visible across all tabs and Hide Game HUD.
  const recallIdx = html.indexOf('id="recallBar"');
  const ribbonEnd = html.indexOf('</section>', html.indexOf('id="spireRibbon"'));
  const handStart = html.indexOf('id="handArena"');
  assert.ok(recallIdx > ribbonEnd && recallIdx < handStart, 'recallBar must live in workspaceBars between ribbon and handArena');

  assert.match(css, /#ffffff/i);
  assert.match(css, /#001970/i);
  assert.match(css, /data-reduced-motion="true"/);
  assert.match(css, /data-hide-hud="true"/);
  assert.match(css, /data-high-contrast="true"/);

  assert.match(appJs, /\.\/spire-canvas\.js/);
  assert.match(appJs, /\.\/hud-modals\.js/);
  assert.match(appJs, /\.\/demo\.js/);
  assert.match(appJs, /lastContactAt/);
  assert.match(appJs, /senderFilter/);
  assert.match(appJs, /Array\.isArray\(cal\?\.\['slots'\]\)/, 'bootstrap must preserve an empty server slots array instead of recomputing from capped events');
  const renderBlock = appJs.slice(appJs.indexOf('function render('), appJs.indexOf('const act ='));
  assert.doesNotMatch(renderBlock, /mountArenaTab/, 'render() must not remount active arena on 1s recall ticks');
  assert.match(renderBlock, /k\s*!==\s*ck/, 'render() must refresh scrolls/chrono only when selected card changes');

  assert.match(canvasJs, /clearRect\(0,\s*0,\s*canvas\.width,\s*canvas\.height\)/);
  assert.match(canvasJs, /238/);
  assert.match(glbJs, /238/);

  const bootBlock = appJs.slice(appJs.indexOf('async function bootstrap('));
  const spireIdx = bootBlock.indexOf("'/api/spire'");
  const demoIdx = bootBlock.indexOf('./demo.js');
  const promiseAllIdx = bootBlock.indexOf('Promise.all(');
  assert.ok(spireIdx > 0 && demoIdx > spireIdx && promiseAllIdx > demoIdx, 'bootstrap must probe /api/spire first and fall back to demo.js before Promise.all');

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

  // Cancelled events (case-insensitive) are ignored identically to free events (#111).
  const loadWithCancelled = chrono.computeLoadPct([
    { startAt: '2026-12-11T10:00:00Z', endAt: '2026-12-11T16:00:00Z', busyStatus: 'Cancelled' },
    { startAt: '2026-12-11T16:00:00Z', endAt: '2026-12-11T17:00:00Z', busyStatus: 'busy' },
  ]);
  assert.equal(loadWithCancelled.busyMinutes, 60);
  assert.equal(loadWithCancelled.overCap, false);
  const openWithCancelled = chrono.deriveOpenSlots(
    [{ startAt: '2026-12-11T15:00:00Z', endAt: '2026-12-11T16:00:00Z', busyStatus: 'CANCELLED' }],
    Date.parse('2026-12-11T15:00:00Z'),
  );
  assert.equal(openWithCancelled[0].startAt, '2026-12-11T15:00:00.000Z');
});

test('hud-modals.js Voice Gate, Style Attunement, honest Jokers, Cull Storm, and sender filter enforce v2 rules', async () => {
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

  const makeState = () => ({
    spire: { clarity_xp: 280, rank_key: 'Dawnlight', streak_days: 1, accuracy_shield: 1, culls_count: 0 },
    ownerDomain: 'example.com',
    hand: [
      { id: 1, message_id: 'm1', thread_key: 't1', from_addr: 'vip@example.com', subject: 'VIP', sender_class: 'priority' },
      { id: 2, message_id: 'm2', thread_key: 't2', from_addr: 'news@promo.example.net', subject: 'Promo', sender_class: 'marketing' },
    ],
    events: [],
    slots: [],
    scrolls: [],
    contacts: [],
    persona: { brevity: 3, warmth: 3, directness: 3, initiatives: [], styleAttunementPct: 80, restDays: [] },
    deckPurityPct: 80,
    noiseSenders: [],
    focusCharters: [],
    jokers: ['dawn_shield', 'vip_beacon', 'voice_mirror'],
    queue: [],
    sel: 0,
    clears: 0,
    chain: 0,
    combo: null as { label: string; chips: number; mult: number; xp: number } | null,
    tab: 'hand' as const,
    senderFilter: null as string | null,
    demoMode: true,
    apiError: null as string | null,
    recall: null,
    timer: null,
  });

  // Honest VIP + unedited Joker chips
  const vipState = makeState();
  const undoVip = modals.burst(vipState, 'Swift Reply', 30, 1.5, 'reply', { isVip: true, unedited: true });
  assert.equal(vipState.combo?.chips, 52);
  assert.equal(vipState.combo?.xp, 78);
  assert.equal(vipState.spire.rank_key, 'Lantern');
  undoVip();
  assert.equal(vipState.spire.clarity_xp, 280);
  assert.equal(vipState.spire.accuracy_shield, 0);

  // Non-VIP + edited reply gets base chips only (30, not +10/+12)
  const plainState = makeState();
  modals.burst(plainState, 'Swift Reply', 30, 1.5, 'reply', { isVip: false, unedited: false });
  assert.equal(plainState.combo?.chips, 30);

  // Exact sender filter
  const filterState = makeState();
  filterState.senderFilter = 'vip@example.com';
  assert.equal(modals.visibleHandCards(filterState).length, 1);
  assert.equal(modals.visibleHandCards(filterState)[0]?.message_id, 'm1');

  // Cull Storm matches marketing/newsletter/list and no-ops when empty
  const cullState = makeState();
  const hostStub = { post: async () => null, setTab: () => {}, render: () => {}, remount: () => {} };
  modals.runAction('cull', cullState, hostStub);
  assert.equal(cullState.hand.length, 1);
  assert.equal(cullState.spire.culls_count, 1);
  const xpAfterFirstCull = cullState.spire.clarity_xp;
  modals.runAction('cull', cullState, hostStub);
  assert.equal(cullState.spire.clarity_xp, xpAfterFirstCull);
  assert.equal(cullState.spire.culls_count, 1);
  if (cullState.timer) clearInterval(cullState.timer);
});

test('all src/ and worker/src/ TypeScript files include SPDX header and 1-line purpose comment', () => {
  const walkTs = (dir: string, out: string[] = []): string[] => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walkTs(full, out);
      else if (entry.name.endsWith('.ts')) out.push(full);
    }
    return out;
  };
  for (const dir of ['src', 'worker/src']) {
    for (const file of walkTs(path.resolve(dir))) {
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).slice(0, 4);
      assert.ok(lines.some((l) => l.includes('SPDX-License-Identifier: Apache-2.0')), `Missing SPDX header in ${file}`);
      assert.ok(
        lines.some((l) => l.startsWith('// ') && !l.includes('SPDX-License-Identifier')),
        `Missing 1-line purpose comment in ${file}`,
      );
    }
  }
});
