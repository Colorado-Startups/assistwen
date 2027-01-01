// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const PUBLIC_DIR = path.resolve('game/public');

interface MockElement {
  tagName: string;
  className: string;
  textContent: string;
  type: string;
  value: string;
  placeholder: string;
  min: string;
  max: string;
  step: string;
  disabled: boolean;
  style: Record<string, string>;
  attrs: Record<string, string>;
  children: Array<MockElement | MockText>;
  listeners: Record<string, Array<() => void>>;
  ownerDocument: MockDocument;
  setAttribute(name: string, val: string): void;
  getAttribute(name: string): string | undefined;
  addEventListener(event: string, fn: () => void): void;
  append(...nodes: Array<MockElement | MockText>): void;
  replaceChildren(...nodes: Array<MockElement | MockText>): void;
  click(): void;
  triggerInput(val: string): void;
}

interface MockText {
  textContent: string;
}

interface MockDocument {
  createElement(tag: string): MockElement;
  createTextNode(text: string): MockText;
}

function createMockDocument(): { doc: MockDocument; container: MockElement } {
  const doc: MockDocument = {
    createTextNode(text: string): MockText {
      return { textContent: text };
    },
    createElement(tag: string): MockElement {
      const el: MockElement = {
        tagName: tag.toUpperCase(),
        className: '',
        textContent: '',
        type: '',
        value: '',
        placeholder: '',
        min: '',
        max: '',
        step: '',
        disabled: false,
        style: {},
        attrs: {},
        children: [],
        listeners: {},
        ownerDocument: doc,
        setAttribute(name: string, val: string) {
          this.attrs[name] = val;
        },
        getAttribute(name: string) {
          return this.attrs[name];
        },
        addEventListener(event: string, fn: () => void) {
          const list = this.listeners[event] ?? [];
          list.push(fn);
          this.listeners[event] = list;
        },
        append(...nodes: Array<MockElement | MockText>) {
          this.children.push(...nodes);
        },
        replaceChildren(...nodes: Array<MockElement | MockText>) {
          this.children = [...nodes];
        },
        click() {
          if (this.disabled) return;
          for (const fn of this.listeners['click'] ?? []) fn();
        },
        triggerInput(val: string) {
          this.value = val;
          for (const fn of this.listeners['input'] ?? []) fn();
        },
      };
      return el;
    },
  };
  return { doc, container: doc.createElement('div') };
}

function collectText(node: MockElement | MockText): string {
  if (!('children' in node)) return node.textContent;
  const parts = [node.textContent, ...node.children.map(collectText)];
  return parts.filter(Boolean).join(' ');
}

function findElements(
  node: MockElement,
  predicate: (el: MockElement) => boolean,
  out: MockElement[] = [],
): MockElement[] {
  if (predicate(node)) out.push(node);
  for (const child of node.children) {
    if ('children' in child) findElements(child, predicate, out);
  }
  return out;
}

test('chrono-grid.js computes 15m buffers, 70% yellow/red load meter, and mounts slot proposals', async () => {
  const mod = await import(pathToFileURL(path.join(PUBLIC_DIR, 'chrono-grid.js')).href);

  const events = [
    {
      id: 'e1',
      title: 'Partner Sync',
      startAt: '2026-12-12T15:00:00Z',
      endAt: '2026-12-12T18:00:00Z',
      attendees: ['alex@outside.example.org'],
    },
    {
      id: 'e2',
      title: 'Team Deep Dive',
      startAt: '2026-12-12T18:30:00Z',
      endAt: '2026-12-12T21:30:00Z',
      attendees: ['sam@example.com'],
    },
  ];
  assert.equal(mod.calculateBufferMinutes(events, 15, 'example.com'), 30);

  const model = mod.buildChronoGridModel({
    events,
    slots: [
      { id: 's1', startAt: '2026-12-12T18:05:00Z', endAt: '2026-12-12T18:25:00Z' },
      { id: 's2', startAt: '2026-12-12T22:00:00Z', endAt: '2026-12-12T22:30:00Z' },
    ],
    focusCharters: [{ id: 'fc-am', label: 'Morning Deep Work', startHourUtc: 14, endHourUtc: 15, dayIso: '2026-12-12' }],
    ownerDomain: 'example.com',
  });

  assert.equal(model.load.pct, 75);
  assert.equal(model.load.overCap, true);
  assert.equal(model.load.warningLevel, 'yellow');
  assert.equal(model.totalBufferMinutes, 30);
  assert.equal(model.safeSlots[0].conflictsWithBuffer, true);
  assert.equal(model.safeSlots[0].safe, false);
  assert.equal(model.safeSlots[1].safe, true);

  const { container } = createMockDocument();
  const proposed: unknown[] = [];
  const protectedIds: string[] = [];
  mod.mountChronoGrid(
    container,
    {
      events,
      slots: [{ id: 's2', startAt: '2026-12-12T22:00:00Z', endAt: '2026-12-12T22:30:00Z' }],
      focusCharters: [{ id: 'fc-am', label: 'Morning Deep Work', startHourUtc: 14, endHourUtc: 15, protected: false }],
      ownerDomain: 'example.com',
    },
    {
      onProposeSlot: (slot: unknown) => proposed.push(slot),
      onProtectFocus: (id: string) => protectedIds.push(id),
    },
  );

  const text = collectText(container);
  assert.match(text, /75%/);
  assert.match(text, /Yellow Warning/);
  assert.match(text, /15m pre\/post buffer/);

  const proposeBtn = findElements(container, (el) => el.tagName === 'BUTTON' && el.textContent === 'Propose Safe Slot')[0];
  assert.ok(proposeBtn);
  proposeBtn.click();
  assert.equal(proposed.length, 1);

  const protectBtn = findElements(container, (el) => el.tagName === 'BUTTON' && el.textContent === 'Protect Focus')[0];
  assert.ok(protectBtn);
  protectBtn.click();
  assert.deepEqual(protectedIds, ['fc-am']);
});

test('contacts-hub.js ranks VIP contacts, filters cleanly, and toggles VIP / filter callbacks', async () => {
  const mod = await import(pathToFileURL(path.join(PUBLIC_DIR, 'contacts-hub.js')).href);

  const contacts = [
    { addr: 'low@example.org', displayName: 'Low Priority', orgDomain: 'example.org', vipTier: 0, replyCount: 2, lastReplyAt: '2026-12-10T10:00:00Z' },
    { addr: 'board@example.com', displayName: 'Board Chair', orgDomain: 'example.com', vipTier: 3, replyCount: 14, lastReplyAt: '2026-12-11T12:00:00Z' },
    { addr: 'ops@example.com', displayName: 'Ops Lead', orgDomain: 'example.com', vipTier: 1, replyCount: 25, lastReplyAt: '2026-12-12T08:00:00Z' },
  ];

  const ranked = mod.rankContactsForHub(contacts);
  assert.deepEqual(ranked.map((c: { addr: string }) => c.addr), [
    'board@example.com',
    'ops@example.com',
    'low@example.org',
  ]);
  assert.equal(mod.rankContactsForHub(contacts, { vipOnly: true }).length, 2);
  assert.equal(mod.rankContactsForHub(contacts, { query: 'ops' })[0].addr, 'ops@example.com');

  const { container } = createMockDocument();
  const vipToggles: Array<{ addr: string; tier: number }> = [];
  const filtered: string[] = [];
  mod.mountContactsHub(
    container,
    { contacts },
    {
      onToggleVip: (addr: string, nextVipTier: number) => vipToggles.push({ addr, tier: nextVipTier }),
      onFilterSender: (addr: string) => filtered.push(addr),
    },
  );

  const text = collectText(container);
  assert.match(text, /Board Chair/);
  assert.match(text, /VIP Tier 3/);
  assert.match(text, /Replies: 14/);

  const filterBeforeToggle = findElements(container, (el) => el.tagName === 'BUTTON' && el.textContent === 'Filter Threads')[0];
  assert.ok(filterBeforeToggle);
  filterBeforeToggle.click();
  assert.deepEqual(filtered, ['board@example.com']);

  const removeVipBtn = findElements(container, (el) => el.tagName === 'BUTTON' && el.textContent === 'Remove VIP')[0];
  assert.ok(removeVipBtn);
  removeVipBtn.click();
  assert.deepEqual(vipToggles, [{ addr: 'board@example.com', tier: 0 }]);

  // After demoting board@example.com, ops@example.com rises to first position.
  const filterAfterToggle = findElements(container, (el) => el.tagName === 'BUTTON' && el.textContent === 'Filter Threads')[0];
  assert.ok(filterAfterToggle);
  filterAfterToggle.click();
  assert.deepEqual(filtered, ['board@example.com', 'ops@example.com']);
});

test('style-quest.js formats style summaries, computes +50 XP cull progress, and mounts controls', async () => {
  const mod = await import(pathToFileURL(path.join(PUBLIC_DIR, 'style-quest.js')).href);

  const summary = mod.formatStyleSummary({
    brevity: 4,
    warmth: 3,
    directness: 5,
    initiatives: ['Inbox Zero', 'Q4 Launch'],
    styleAttunementPct: 88,
  });
  assert.match(summary, /Brevity 4\/5/);
  assert.match(summary, /2 initiatives/);
  assert.match(summary, /Attunement 88%/);

  const noiseSenders = [
    { addr: 'news@promo.example.net', count: 18, subject: 'Weekly Digest' },
    { addr: 'alerts@saas.example.org', count: 9, subject: 'Product Updates' },
  ];
  const progress = mod.computeCullProgress(60, noiseSenders, ['news@promo.example.net']);
  assert.equal(progress.purityPct, 80);
  assert.equal(progress.culledCount, 1);
  assert.equal(progress.earnedClarityXp, 50);
  assert.equal(progress.potentialClarityXp, 50);

  const { container } = createMockDocument();
  const saved: Array<{ brevity: number; initiatives: string[] }> = [];
  const culled: string[] = [];
  mod.mountStyleQuest(
    container,
    {
      persona: { brevity: 4, warmth: 3, directness: 4, initiatives: ['Q4 Launch'], styleAttunementPct: 90 },
      deckPurityPct: 60,
      noiseSenders,
    },
    {
      onSavePersona: (persona: { brevity: number; initiatives: string[] }) => saved.push(persona),
      onCullSender: (addr: string) => culled.push(addr),
    },
  );

  const initInput = findElements(container, (el) => el.tagName === 'INPUT' && el.type === 'text')[0];
  const addInitBtn = findElements(container, (el) => el.tagName === 'BUTTON' && el.textContent === 'Add Initiative')[0];
  assert.ok(initInput && addInitBtn);
  initInput.value = 'Board Prep';
  addInitBtn.click();

  const saveBtn = findElements(container, (el) => el.tagName === 'BUTTON' && el.textContent === 'Save Persona')[0];
  assert.ok(saveBtn);
  saveBtn.click();
  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0]?.initiatives, ['Q4 Launch', 'Board Prep']);

  const cullBtn = findElements(container, (el) => el.tagName === 'BUTTON' && el.textContent === 'Cull (+50 Clarity XP)')[0];
  assert.ok(cullBtn);
  cullBtn.click();
  assert.deepEqual(culled, ['news@promo.example.net']);
  assert.match(collectText(container), /Deck Purity 80%/);
});

test('scroll-drawer.js classifies iWork/size policies, detects external leak risk, and stages scrolls', async () => {
  const mod = await import(pathToFileURL(path.join(PUBLIC_DIR, 'scroll-drawer.js')).href);

  const pagesScroll = {
    fileId: 'sc-1',
    provider: 'icloud',
    name: 'Board-Memo.pages',
    sizeBytes: 512_000,
    sharedExternal: true,
  };
  const largeDeck = {
    fileId: 'sc-2',
    provider: 'google',
    name: 'Keynote-Deck.key',
    sizeBytes: 200 * 1024 * 1024,
    sharedExternal: false,
  };
  const sheetScroll = {
    fileId: 'sc-3',
    provider: 'icloud',
    name: 'Forecast.numbers',
    sizeBytes: 12 * 1024 * 1024,
    sharedExternal: false,
  };

  assert.equal(mod.classifyScrollDisplay(pagesScroll).policy, 'inline');
  assert.equal(mod.classifyScrollDisplay(pagesScroll).iworkBadge, 'iWork .pages Scroll');
  assert.equal(mod.classifyScrollDisplay(sheetScroll).policy, 'upload_session');
  assert.equal(mod.classifyScrollDisplay(sheetScroll).iworkBadge, 'iWork .numbers Scroll');
  assert.equal(mod.classifyScrollDisplay(largeDeck).policy, 'share_link');
  assert.equal(mod.classifyScrollDisplay(largeDeck).iworkBadge, 'iWork .key Scroll');

  assert.equal(mod.hasExternalLeakRisk(pagesScroll, ['partner@outside.example.org'], 'example.com'), true);
  assert.equal(mod.hasExternalLeakRisk(pagesScroll, ['teammate@example.com'], 'example.com'), false);

  const { container } = createMockDocument();
  const staged: unknown[] = [];
  mod.mountScrollDrawer(
    container,
    {
      scrolls: [pagesScroll, sheetScroll, largeDeck],
      recipients: ['partner@outside.example.org'],
      ownerDomain: 'example.com',
    },
    {
      onAttachScroll: (scroll: unknown) => staged.push(scroll),
    },
  );

  const text = collectText(container);
  assert.match(text, /External-Recipient Leak Warning/);
  assert.match(text, /iWork \.pages Scroll/);
  assert.match(text, /iWork \.numbers Scroll/);
  assert.match(text, /iWork \.key Scroll/);
  assert.match(text, /upload_session/);
  assert.match(text, /share_link/);

  const stageBtns = findElements(container, (el) => el.tagName === 'BUTTON' && el.textContent === 'Stage Scroll Proposal');
  assert.equal(stageBtns.length, 3);
  assert.match(stageBtns[0]?.getAttribute('aria-label') ?? '', /Board-Memo\.pages/);
  stageBtns[0]?.click();
  assert.equal(staged.length, 1);
});

test('chrono-grid.js keeps multi-day schedule green below 70%/day, isolates Day View slots, disables blocked slots, and toggles focus locally', async () => {
  const mod = await import(pathToFileURL(path.join(PUBLIC_DIR, 'chrono-grid.js')).href);

  // Two days each with 4h (240m / 480m = 50% < 70%) must stay safe/green in Week View.
  const multiDayEvents = [
    { id: 'd1', title: 'Day 1 Sync', startAt: '2026-12-14T15:00:00Z', endAt: '2026-12-14T19:00:00Z' },
    { id: 'd2', title: 'Day 2 Sync', startAt: '2026-12-15T15:00:00Z', endAt: '2026-12-15T19:00:00Z' },
  ];
  const weekModel = mod.buildChronoGridModel({
    events: multiDayEvents,
    slots: [
      { id: 's-d1-blocked', startAt: '2026-12-14T16:00:00Z', endAt: '2026-12-14T16:30:00Z' },
      { id: 's-d1-open', startAt: '2026-12-14T20:00:00Z', endAt: '2026-12-14T20:30:00Z' },
      { id: 's-d2-open', startAt: '2026-12-15T20:00:00Z', endAt: '2026-12-15T20:30:00Z' },
    ],
    focusCharters: [{ id: 'fc-focus', label: 'Morning Focus', startHourUtc: 14, endHourUtc: 15, protected: true }],
    viewMode: 'week',
  });
  assert.equal(weekModel.load.pct, 50);
  assert.equal(weekModel.load.overCap, false);
  assert.equal(weekModel.load.warningLevel, 'safe');
  assert.equal(weekModel.days.length, 2);
  assert.equal(weekModel.days[0].load.pct, 50);
  assert.equal(weekModel.days[1].load.pct, 50);

  const { container } = createMockDocument();
  const proposed: Array<{ id?: string }> = [];
  const protectedIds: string[] = [];
  mod.mountChronoGrid(
    container,
    {
      events: multiDayEvents,
      slots: [
        { id: 's-d1-blocked', startAt: '2026-12-14T16:00:00Z', endAt: '2026-12-14T16:30:00Z' },
        { id: 's-d1-open', startAt: '2026-12-14T20:00:00Z', endAt: '2026-12-14T20:30:00Z' },
        { id: 's-d2-open', startAt: '2026-12-15T20:00:00Z', endAt: '2026-12-15T20:30:00Z' },
      ],
      focusCharters: [{ id: 'fc-focus', label: 'Morning Focus', startHourUtc: 14, endHourUtc: 15, protected: true }],
      viewMode: 'week',
    },
    {
      onProposeSlot: (slot: { id?: string }) => proposed.push(slot),
      onProtectFocus: (id: string) => protectedIds.push(id),
    },
  );

  // Blocked slot button must be disabled and never fire onProposeSlot.
  const blockedBtn = findElements(container, (el) => el.tagName === 'BUTTON' && el.textContent === 'Slot Blocked')[0];
  assert.ok(blockedBtn);
  assert.equal(blockedBtn.disabled, true);
  assert.equal((blockedBtn.listeners['click'] ?? []).length, 0);
  blockedBtn.click();
  assert.equal(proposed.length, 0);

  // Safe slot button carries contextual aria-label.
  const safeBtns = findElements(container, (el) => el.tagName === 'BUTTON' && el.textContent === 'Propose Safe Slot');
  assert.equal(safeBtns.length, 2);
  assert.match(safeBtns[0]?.getAttribute('aria-label') ?? '', /Propose Safe Slot/);

  // Focus protect button toggles local state immediately in place.
  const protectBtnBefore = findElements(container, (el) => el.tagName === 'BUTTON' && el.textContent === 'Protected')[0];
  assert.ok(protectBtnBefore);
  protectBtnBefore.click();
  assert.deepEqual(protectedIds, ['fc-focus']);
  const protectBtnAfter = findElements(container, (el) => el.tagName === 'BUTTON' && el.textContent === 'Protect Focus')[0];
  assert.ok(protectBtnAfter);

  // Switching to Day View renders only the active day's slots (2026-12-14 = Twilight 24, 11726, excluding 2026-12-15).
  const dayViewBtn = findElements(container, (el) => el.tagName === 'BUTTON' && el.textContent === 'Day View')[0];
  assert.ok(dayViewBtn);
  dayViewBtn.click();
  const dayViewText = collectText(container);
  assert.match(dayViewText, /Holocene Earth Chrono-Grid/);
  assert.match(dayViewText, /Twilight 24, 11726/);
  assert.match(dayViewText, /Dec 14, 2026/);
  assert.doesNotMatch(dayViewText, /Twilight 25, 11726/);
  assert.doesNotMatch(dayViewText, /Dec 15, 2026/);

  // Toggling to Roman Empire flips heading to Dark Side compatibility view while preserving Holocene secondary.
  const recBtn = findElements(container, (el) => el.tagName === 'BUTTON' && el.textContent === 'Roman Empire')[0];
  assert.ok(recBtn);
  recBtn.click();
  const recText = collectText(container);
  assert.match(recText, /Roman Empire Chrono-Grid/);
  assert.match(recText, /Dec 14, 2026/);
  assert.match(recText, /Twilight 24, 11726/);
});

test('contacts-hub.js keeps same input reference across keystrokes and ignores empty addr in counts', async () => {
  const mod = await import(pathToFileURL(path.join(PUBLIC_DIR, 'contacts-hub.js')).href);
  const { container } = createMockDocument();
  mod.mountContactsHub(
    container,
    {
      contacts: [
        { addr: '', displayName: 'Missing Email', vipTier: 2, replyCount: 5 },
        { addr: 'vip@example.com', displayName: 'VIP One', vipTier: 2, replyCount: 10 },
        { addr: 'peer@example.org', displayName: 'Peer Two', vipTier: 0, replyCount: 3 },
      ],
    },
    { onToggleVip: () => {}, onFilterSender: () => {} },
  );

  // Header count must ignore the empty-addr entry (1 VIP / 2 Total).
  assert.match(collectText(container), /1 VIP \/ 2 Total/);

  const initialInput = findElements(container, (el) => el.tagName === 'INPUT' && el.type === 'search')[0];
  assert.ok(initialInput);
  initialInput.triggerInput('vip');
  const afterKeystroke1 = findElements(container, (el) => el.tagName === 'INPUT' && el.type === 'search')[0];
  assert.strictEqual(afterKeystroke1, initialInput);

  initialInput.triggerInput('peer');
  const afterKeystroke2 = findElements(container, (el) => el.tagName === 'INPUT' && el.type === 'search')[0];
  assert.strictEqual(afterKeystroke2, initialInput);
  assert.match(collectText(container), /Peer Two/);
  assert.doesNotMatch(collectText(container), /VIP One/);

  const filterBtn = findElements(container, (el) => el.tagName === 'BUTTON' && el.textContent === 'Filter Threads')[0];
  assert.match(filterBtn?.getAttribute('aria-label') ?? '', /Peer Two/);
});

test('style-quest.js ignores unknown culledAddrs in computeCullProgress and keeps initInput mounted', async () => {
  const mod = await import(pathToFileURL(path.join(PUBLIC_DIR, 'style-quest.js')).href);

  const noiseSenders = [
    { addr: 'news@promo.example.net', count: 18, subject: 'Weekly Digest' },
    { addr: 'alerts@saas.example.org', count: 9, subject: 'Product Updates' },
  ];
  const unknownProgress = mod.computeCullProgress(60, noiseSenders, ['unknown@outside.example.org']);
  assert.equal(unknownProgress.purityPct, 60);
  assert.equal(unknownProgress.culledCount, 0);
  assert.equal(unknownProgress.earnedClarityXp, 0);

  const { container } = createMockDocument();
  mod.mountStyleQuest(
    container,
    {
      persona: { brevity: 3, warmth: 3, directness: 3, initiatives: ['Inbox Zero'] },
      deckPurityPct: 60,
      noiseSenders,
    },
    { onSavePersona: () => {}, onCullSender: () => {} },
  );

  const initInputBefore = findElements(container, (el) => el.tagName === 'INPUT' && el.type === 'text')[0];
  const addInitBtn = findElements(container, (el) => el.tagName === 'BUTTON' && el.textContent === 'Add Initiative')[0];
  assert.ok(initInputBefore && addInitBtn);
  initInputBefore.value = 'Q4 Launch';
  addInitBtn.click();

  const initInputAfter = findElements(container, (el) => el.tagName === 'INPUT' && el.type === 'text')[0];
  assert.strictEqual(initInputAfter, initInputBefore);
  assert.equal(initInputAfter?.value, '');

  const rmBtn = findElements(container, (el) => el.tagName === 'BUTTON' && el.textContent === 'Remove')[0];
  assert.match(rmBtn?.getAttribute('aria-label') ?? '', /Remove initiative Inbox Zero/);
});

test('chrono-grid.js expands UTC-midnight-crossing events across both day columns and sums Week View busyMinutes', async () => {
  const mod = await import(pathToFileURL(path.join(PUBLIC_DIR, 'chrono-grid.js')).href);

  const model = mod.buildChronoGridModel({
    events: [
      {
        id: 'midnight-wrap',
        title: 'Late Release Window',
        startAt: '2026-12-14T23:30:00Z',
        endAt: '2026-12-15T01:30:00Z',
      },
    ],
    slots: [],
    focusCharters: [],
    viewMode: 'week',
  });

  assert.deepEqual(model.days.map((d: { dayKey: string }) => d.dayKey), ['2026-12-14', '2026-12-15']);
  assert.equal(model.days[0].load.busyMinutes, 30);
  assert.equal(model.days[0].events.length, 1);
  assert.equal(model.days[1].load.busyMinutes, 90);
  assert.equal(model.days[1].events.length, 1);
  assert.equal(model.load.busyMinutes, 120);
});

test('mountArenaTab tracks current selected hand card dynamically in scrolls and chrono arenas', async () => {
  const modals = await import(pathToFileURL(path.join(PUBLIC_DIR, 'hud-modals.js')).href);
  const { container } = createMockDocument();
  const state = {
    spire: { clarity_xp: 0, rank_key: 'Dawnlight', streak_days: 1, accuracy_shield: 1, culls_count: 0 },
    ownerDomain: 'example.com',
    hand: [
      { id: 1, message_id: 'm-int', thread_key: 't1', from_addr: 'sam@example.com', subject: 'Internal Standup' },
      { id: 2, message_id: 'm-ext', thread_key: 't2', from_addr: 'alex@partner.example.org', subject: 'External Deck' },
    ],
    events: [],
    slots: [{ startAt: '2026-12-12T18:00:00Z', endAt: '2026-12-12T18:30:00Z' }],
    scrolls: [{ file_id: 'sc-1', provider: 'google', name: 'Q4.pdf', shared_external: 0, size_bytes: 1024 }],
    contacts: [],
    persona: { brevity: 3, warmth: 3, directness: 3, initiatives: [], styleAttunementPct: 80, restDays: [] },
    deckPurityPct: 100,
    noiseSenders: [],
    focusCharters: [],
    jokers: ['dawn_shield'],
    queue: [] as Array<{ kind: string; title: string }>,
    sel: 0,
    clears: 0,
    chain: 0,
    combo: null,
    tab: 'scrolls' as const,
    senderFilter: null,
    demoMode: false,
    authMode: 'live' as const,
    csrfToken: 'csrf-test',
    apiError: null,
    recall: null,
    timer: null,
  };
  const posted: Array<{ path: string; body: { kind?: string; payloadText?: string } }> = [];
  let waitPost: (() => void) | null = null;
  let postSeq = 0;
  const nextPost = () => new Promise<void>((resolve) => { waitPost = resolve; });
  const hostStub = {
    post: async (p: string, body: unknown) => {
      postSeq += 1;
      posted.push({ path: p, body: body as { kind?: string; payloadText?: string } });
      const done = waitPost;
      waitPost = null;
      done?.();
      return { ok: true, id: `hud_srv_${postSeq}`, digestSha256: `${'a'.repeat(8)}${'b'.repeat(56)}` };
    },
    setTab: () => {},
    render: () => {},
    remount: () => {},
  };

  try {
    // Mount Scrolls on internal card: no leak banner.
    await modals.mountArenaTab('scrolls', container, state, hostStub);
    assert.doesNotMatch(collectText(container), /External-Recipient Leak Warning/);

    // Switch selection to external card BEFORE clicking Stage: callback reads live card.
    state.sel = 1;
    const stageBeforeRemount = findElements(container, (el) => el.tagName === 'BUTTON' && el.textContent === 'Stage Scroll Proposal')[0];
    assert.ok(stageBeforeRemount);
    const p1 = nextPost();
    stageBeforeRemount.click();
    assert.equal(posted.length, 0, 'triage POST must wait until 10s recall expires (#84)');
    for (let i = 0; i < 20 && !state.recall; i += 1) await new Promise((r) => setTimeout(r, 5));
    await modals.flushPendingRecall(state, hostStub);
    await p1;
    assert.match(posted[0]?.body.payloadText ?? '', /alex@partner\.example\.org/);
    assert.equal((state.queue[0] as { id?: string })?.id, 'hud_srv_1');

    // Remounting Scrolls on external card updates the leak warning banner.
    await modals.mountArenaTab('scrolls', container, state, hostStub);
    assert.match(collectText(container), /External-Recipient Leak Warning.*alex@partner\.example\.org/);

    // Chrono-Grid displays target card and uses live selection when proposing a slot.
    state.sel = 0;
    await modals.mountArenaTab('chrono', container, state, hostStub);
    assert.match(collectText(container), /Target: Internal Standup \(sam@example\.com\)/);

    state.sel = 1;
    const proposeBtn = findElements(container, (el) => el.tagName === 'BUTTON' && el.textContent === 'Propose Safe Slot')[0];
    assert.ok(proposeBtn);
    const p2 = nextPost();
    proposeBtn.click();
    assert.equal(posted.length, 1, 'calendar triage POST must wait until 10s recall expires (#84)');
    for (let i = 0; i < 20 && !state.recall; i += 1) await new Promise((r) => setTimeout(r, 5));
    await modals.flushPendingRecall(state, hostStub);
    await p2;
    assert.match(posted[1]?.body.payloadText ?? '', /External Deck \(alex@partner\.example\.org\)/);
    assert.equal((state.queue[0] as { id?: string })?.id, 'hud_srv_2');

    await modals.mountArenaTab('chrono', container, state, hostStub);
    assert.match(collectText(container), /Target: External Deck \(alex@partner\.example\.org\)/);
  } finally {
    if (state.timer) clearInterval(state.timer);
  }
});

test('chrono-grid.js excludes cancelled events from load, buffers, display columns, and slot conflicts (#111)', async () => {
  const mod = await import(pathToFileURL(path.join(PUBLIC_DIR, 'chrono-grid.js')).href);
  const events = [
    {
      id: 'ev-cancelled-ext',
      title: 'Cancelled External Call',
      startAt: '2026-12-14T16:00:00Z',
      endAt: '2026-12-14T18:00:00Z',
      busyStatus: 'cancelled',
      isExternal: true,
    },
    {
      id: 'ev-live',
      title: 'Active Sync',
      startAt: '2026-12-14T19:00:00Z',
      endAt: '2026-12-14T19:30:00Z',
      busyStatus: 'busy',
    },
  ];
  assert.equal(mod.calculateBufferMinutes(events, 15, 'example.com'), 0);
  const load = mod.computeChronoLoad(events, 480, 'example.com', '2026-12-14');
  assert.equal(load.busyMinutes, 30);

  const model = mod.buildChronoGridModel({
    events,
    slots: [{ id: 's-open', startAt: '2026-12-14T16:00:00Z', endAt: '2026-12-14T16:30:00Z' }],
    focusCharters: [],
    viewMode: 'day',
    ownerDomain: 'example.com',
  });
  assert.equal(model.totalBufferMinutes, 0);
  assert.equal(model.load.busyMinutes, 30);
  assert.deepEqual(
    model.days[0].events.map((ev: { id: string }) => ev.id),
    ['ev-live'],
  );
  assert.equal(model.safeSlots[0].safe, true);
  assert.equal(model.safeSlots[0].conflictsWithEvent, false);
  assert.equal(model.safeSlots[0].conflictsWithBuffer, false);
});

test('Recall Undo cancels /api/triage, /api/contacts, and /api/persona writes, serializes rapid toggles, and rolls back rejected commits (#84)', async () => {
  const modals = await import(pathToFileURL(path.join(PUBLIC_DIR, 'hud-modals.js')).href);
  const { container } = createMockDocument();
  const posted: Array<{ path: string; body: Record<string, unknown> }> = [];
  const state = {
    spire: { clarity_xp: 0, rank_key: 'Dawnlight', streak_days: 1, accuracy_shield: 1, culls_count: 0 },
    ownerDomain: 'example.com',
    hand: [{ id: 1, message_id: 'm1', thread_key: 't1', from_addr: 'vip@example.org', subject: 'Hello' }],
    events: [],
    slots: [],
    scrolls: [],
    contacts: [{ email: 'vip@example.org', name: 'VIP', orgDomain: 'example.org', vipTier: 0, replyCount: 3, lastReplyAt: '2026-12-30T10:00:00Z' }],
    persona: { brevity: 3, warmth: 3, directness: 3, initiatives: ['Ship v2'], styleAttunementPct: 80, restDays: [] },
    deckPurityPct: 100,
    noiseSenders: [],
    focusCharters: [{ id: 'fc-1', label: 'Morning Focus', startHourUtc: 15, endHourUtc: 16, protected: true }],
    jokers: ['dawn_shield'],
    queue: [] as Array<{ id: string; kind: string; title: string; state: string; digestShort: string }>,
    sel: 0,
    clears: 0,
    chain: 0,
    combo: null,
    tab: 'contacts' as 'contacts' | 'style' | 'chrono',
    senderFilter: null,
    demoMode: false,
    authMode: 'live' as const,
    csrfToken: 'csrf-84',
    apiError: null,
    recall: null as null | { left: number; label: string; undo: () => void },
    timer: null as ReturnType<typeof setInterval> | null,
  };
  const host = {
    post: async (p: string, body: unknown): Promise<unknown> => {
      posted.push({ path: p, body: body as Record<string, unknown> });
      return p === '/api/triage'
        ? { ok: true, id: 'hud_real_uuid_1', digestSha256: '12345678abcdef' }
        : { ok: true };
    },
    setTab: () => {},
    render: () => {},
    remount: () => {},
  };
  const triggerUndo = () => {
    if (state.timer) { clearInterval(state.timer); state.timer = null; }
    const fn = state.recall?.undo;
    state.recall = null;
    fn?.();
  };

  try {
    // 1. Triage stage -> Recall cancels remote POST completely.
    await modals.queueAction(state, host, 'reply', 'Draft Reply', 'Plain text body');
    assert.equal(posted.length, 0);
    assert.equal(state.queue.length, 1);
    triggerUndo();
    await modals.flushPendingRecall(state, host);
    assert.equal(posted.length, 0);
    assert.equal(state.queue.length, 0);

    // 2. Triage flush replaces temporary q_ ID with server hud_ ID.
    await modals.queueAction(state, host, 'reply', 'Accepted Reply', 'Accepted body');
    assert.equal(posted.length, 0);
    await modals.flushPendingRecall(state, host);
    assert.equal(posted.length, 1);
    assert.equal(posted[0]?.path, '/api/triage');
    assert.equal(state.queue[0]?.id, 'hud_real_uuid_1');
    assert.equal(state.queue[0]?.digestShort, '12345678');

    // 3. VIP toggle -> Recall cancels remote POST and restores tier 0.
    await modals.mountArenaTab('contacts', container, state, host);
    const vipBtn = findElements(container, (el) => el.tagName === 'BUTTON' && /^(Promote|Remove) VIP$/.test(el.textContent ?? ''))[0];
    assert.ok(vipBtn);
    vipBtn.click();
    assert.equal(state.contacts[0]?.vipTier, 1);
    assert.equal(posted.length, 1);
    triggerUndo();
    await modals.flushPendingRecall(state, host);
    assert.equal(posted.length, 1);
    assert.equal(state.contacts[0]?.vipTier, 0);

    // 4. Rapid repeated VIP toggle serializes previous commit before starting next recall; rejected live write rolls back.
    await modals.mountArenaTab('contacts', container, state, host);
    const rapid1 = findElements(container, (el) => el.tagName === 'BUTTON' && /^(Promote|Remove) VIP$/.test(el.textContent ?? ''))[0];
    assert.ok(rapid1);
    rapid1.click();
    assert.equal(state.contacts[0]?.vipTier, 1);
    const rapid2 = findElements(container, (el) => el.tagName === 'BUTTON' && /^(Promote|Remove) VIP$/.test(el.textContent ?? ''))[0];
    assert.ok(rapid2);
    // rapid2 flushes rapid1 (tier 1, succeeds) then queues rapid2 (tier 0, fails -> rolls back to 1).
    let contactPosts = 0;
    const origPost = host.post;
    host.post = async (p: string, body: unknown) => {
      if (p === '/api/contacts') {
        contactPosts += 1;
        if (contactPosts === 2) {
          posted.push({ path: p, body: body as Record<string, unknown> });
          return null;
        }
      }
      return origPost(p, body);
    };
    rapid2.click();
    await modals.flushPendingRecall(state, host);
    host.post = origPost;
    assert.equal(contactPosts, 2);
    assert.equal(state.contacts[0]?.vipTier, 1, 'rejected second toggle should roll back to previous tier');

    // 5. Persona save -> Recall cancels /api/persona POST.
    state.tab = 'style';
    await modals.mountArenaTab('style', container, state, host);
    const saveBtn = findElements(container, (el) => el.tagName === 'BUTTON' && /Save/i.test(el.textContent ?? ''))[0];
    assert.ok(saveBtn);
    const beforeCount = posted.length;
    saveBtn.click();
    assert.equal(posted.length, beforeCount);
    triggerUndo();
    await modals.flushPendingRecall(state, host);
    assert.equal(posted.length, beforeCount);

    // 6. Focus charter toggle -> Recall cancels /api/persona POST.
    state.tab = 'chrono';
    await modals.mountArenaTab('chrono', container, state, host);
    const focusBtn = findElements(container, (el) => el.tagName === 'BUTTON' && /Protect|Unprotect|Focus/i.test(el.textContent ?? ''))[0];
    assert.ok(focusBtn);
    focusBtn.click();
    assert.equal(posted.length, beforeCount);
    triggerUndo();
    await modals.flushPendingRecall(state, host);
    assert.equal(posted.length, beforeCount);
    assert.equal(state.focusCharters[0]?.protected, true);

    // 7. Partial-failure ordering: queueAction posts /api/triage FIRST and skips extraCommit on failure,
    //    and commit failure reverts only XP delta without burning accuracy_shield or wiping chain.
    const shieldedBefore = state.spire.accuracy_shield;
    let extraCalled = false;
    let extraUndone = false;
    const origPost2 = host.post;
    host.post = async (p: string, body: unknown): Promise<unknown> => {
      posted.push({ path: p, body: body as Record<string, unknown> });
      if (p === '/api/triage') return null;
      return { ok: true };
    };
    const chainBeforeFail = state.chain;
    const xpBeforeFail = state.spire.clarity_xp;
    await modals.queueAction(
      state,
      host,
      'reply',
      'Failing Triage',
      'Body',
      'Swift Reply',
      30,
      1.5,
      'reply',
      () => { extraUndone = true; },
      undefined,
      async () => { extraCalled = true; },
    );
    await modals.flushPendingRecall(state, host);
    host.post = origPost2;
    assert.equal(extraCalled, false, 'extraCommit (/api/persona) must not run when /api/triage fails');
    assert.equal(extraUndone, true);
    assert.equal(state.spire.clarity_xp, xpBeforeFail);
    assert.equal(state.spire.accuracy_shield, shieldedBefore, 'commit failure must not burn accuracy_shield');
    assert.equal(state.chain, chainBeforeFail + 1, 'commit failure must not rewind chain');
  } finally {
    if (state.timer) clearInterval(state.timer);
  }
});
