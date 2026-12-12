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
  stageBtns[0]?.click();
  assert.equal(staged.length, 1);
});
