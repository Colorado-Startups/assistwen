import { computeLoadPct, formatSlotLabel, findExternalRecipients, deriveOpenSlots } from './chrono.js';
import type { CalEvent, DemoContact, DemoFocusCharter, DemoNoiseSender, HandItem, ScrollItem, SlotItem } from './demo.js';
import type { ArenaHostState, ArenaTab, QueueItem } from './hud-modals.js';

const JOKERS: Record<string, string> = {
  dawn_shield: 'Dawn Shield 1.0x', vip_beacon: 'VIP Beacon +10', chrono_glass: 'Chrono Glass 2.0x',
  scroll_binder: 'Scroll Binder 1.5x', sweep_lantern: 'Sweep Lantern +15', radiant_spire: 'Radiant Spire 3.0x', voice_mirror: 'Voice Mirror +12',
};
const ACT_KEYS: Record<string, string> = { e: 'seal', r: 'reply', s: 'chrono', c: 'scroll', f: 'cull', u: 'unsub' };

const S: ArenaHostState = {
  spire: { clarity_xp: 0, rank_key: 'Dawnlight', streak_days: 1, accuracy_shield: 1, culls_count: 0 },
  ownerDomain: 'example.com',
  hand: [], events: [], slots: [], scrolls: [], contacts: [],
  persona: { brevity: 3, warmth: 3, directness: 3, initiatives: [], styleAttunementPct: 80, restDays: [] },
  deckPurityPct: 100, noiseSenders: [], focusCharters: [],
  jokers: ['dawn_shield', 'vip_beacon', 'chrono_glass'],
  queue: [], sel: 0, clears: 0, chain: 0, combo: null, tab: 'hand',
  senderFilter: null, demoMode: false, apiError: null, recall: null, timer: null,
};

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T | null;
const txt = (id: string, v: string) => { const n = $(id); if (n) n.textContent = v; };
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, t?: string) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (t !== undefined) n.textContent = t;
  return n;
};
const btn = (cls: string, t: string, fn: () => void) => { const b = el('button', cls, t); b.type = 'button'; b.onclick = fn; return b; };
async function apiJson<T = Record<string, unknown>>(p: string, o?: RequestInit): Promise<T | null> {
  const isPost = o?.method === 'POST';
  try {
    const r = await fetch(p, o);
    if (!r.ok) {
      if (isPost && !S.demoMode) { S.apiError = `Sync error (${r.status}) on ${p}`; render(); }
      return null;
    }
    if (isPost && S.apiError) { S.apiError = null; render(); }
    return (await r.json()) as T;
  } catch {
    if (isPost && !S.demoMode) { S.apiError = `Offline write error on ${p}`; render(); }
    return null;
  }
}
const post = (p: string, b: unknown) => apiJson(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
const modals = () => import('./hud-modals.js');
const visHand = () => (S.senderFilter ? S.hand.filter((c) => c.from_addr.trim().toLowerCase() === S.senderFilter) : S.hand);
const remount = () => { if (S.tab !== 'hand') void modals().then((m) => m.mountArenaTab(S.tab, $('arenaMount'), S, host)); };
const host = { post, setTab, render, remount };

function setTab(t: ArenaTab): void {
  S.tab = t;
  document.querySelectorAll<HTMLElement>('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset['tab'] === t)));
  $('handArena')?.classList.toggle('hidden', t !== 'hand');
  $('arenaMount')?.classList.toggle('hidden', t === 'hand');
  render();
  if (t !== 'hand') remount();
}

function render(): void {
  const visible = visHand();
  S.sel = Math.min(S.sel, Math.max(0, visible.length - 1));
  const cur = visible[S.sel], rank = S.spire.rank_key || 'Dawnlight';
  for (const [id, v] of [
    ['rankBadge', rank], ['xpValue', String(S.spire.clarity_xp || 0)], ['streakValue', `${S.spire.streak_days || 0}d`],
    ['handValue', `${Math.min(5, S.clears)}/5`], ['purityValue', `${S.deckPurityPct}%`], ['attunementValue', `${S.persona.styleAttunementPct}%`],
    ['shieldBadge', S.spire.accuracy_shield > 0 ? `Dawn Shield ${S.spire.accuracy_shield}` : 'Shield Spent'],
    ['stormLabel', visible.length ? `${visible.length} cards active` : 'Inbox Zero Cleared'],
    ['detailSubject', cur ? cur.subject : 'Inbox Zero Achieved'],
    ['detailMeta', cur ? `From ${cur.from_addr} | Thread ${cur.thread_key}` : 'Press Quiet Spire or wait for new incoming mail.'],
    ['detailBody', cur ? (cur.body_text || 'Headers synced. Open in desktop app for full text.') : ''],
  ] as const) txt(id, v);

  const cb = $('comboBanner');
  if (cb) {
    cb.classList.toggle('hidden', !S.combo);
    if (S.combo) cb.textContent = `${S.combo.label}: ${S.combo.chips} x ${S.combo.mult.toFixed(1)} = +${S.combo.xp} XP`;
  }

  $('hudToast')?.classList.toggle('hidden', !S.apiError);
  if (S.apiError) txt('hudToast', S.apiError);

  const fb = $('filterBar');
  if (fb) {
    fb.classList.toggle('hidden', !S.senderFilter);
    if (S.senderFilter) {
      fb.replaceChildren(
        el('span', 'pill shield', `Filtered: ${S.senderFilter}`),
        btn('btn-ghost', 'Clear', () => { S.senderFilter = null; S.sel = 0; render(); }),
      );
    }
  }

  $('jokerStrip')?.replaceChildren(
    ...S.jokers.slice(0, 3).map((id, i) => btn('joker-slot', JOKERS[id] ?? id, () => void modals().then((m) => m.swapJoker(S, host, i)))),
    el('span', 'pill shield', `Chain ${S.chain} | ${(1 + Math.min(4, S.chain) * 0.5).toFixed(1)}x`),
  );

  const cards = visible.map((c, i) => {
    const b = btn('hand-card', '', () => { S.sel = i; render(); });
    b.setAttribute('role', 'option');
    b.setAttribute('aria-selected', String(i === S.sel));
    b.append(el('strong', '', c.subject), el('div', 'sub', `${c.from_addr} | ${c.sender_class || 'inbox'}`));
    return b;
  });
  $('handList')!.replaceChildren(...(cards.length ? cards : [el('p', 'sub', 'Mirror Spire clear. Quiet Spire ready.')]));

  const load = computeLoadPct(S.events.map((e) => ({ startAt: e.start_at, endAt: e.end_at, busyStatus: e.busy_status })));
  txt('loadBadge', `Load ${load.pct}%`);
  $('loadBadge')!.className = load.overCap ? 'pill warn' : 'pill';
  $('loadBar')!.style.width = `${load.pct}%`;
  $('loadBar')!.className = load.overCap ? 'meter-fill over' : 'meter-fill';

  $('slotChips')!.replaceChildren(...S.slots.slice(0, 3).map((s) =>
    btn('btn-secondary', formatSlotLabel(s.startAt, s.endAt), () =>
      void modals().then((m) => m.queueAction(S, host, 'calendar', `Schedule: ${formatSlotLabel(s.startAt, s.endAt)}`, `${cur?.subject ?? 'Meeting'} @ ${s.startAt}`, 'Time-Turner', 40, 2, 'chrono'))),
  ));

  const ext = cur ? findExternalRecipients([cur.from_addr], S.ownerDomain) : [];
  $('leakBanner')!.classList.toggle('hidden', !ext.length);
  if (ext.length) txt('leakBanner', `External recipient domain detected: ${ext.join(', ')}`);

  $('scrollList')!.replaceChildren(...S.scrolls.map((sc) =>
    btn('hand-card', `[${sc.provider}] ${sc.name}${sc.shared_external ? ' (External share)' : ''}`, () =>
      void modals().then((m) => m.queueAction(S, host, 'scroll', `Attach ${sc.name}`, `Scroll ${sc.provider}:${sc.file_id} for ${cur?.from_addr ?? 'draft'}`, 'Scroll Binder', 25, 1.5, 'scroll'))),
  ));

  $('queueList')!.replaceChildren(...(S.queue.length
    ? S.queue.map((q) => el('div', 'hand-card', `[${q.state}] ${q.title} | ${q.digestShort}`))
    : [el('p', 'sub', 'No pending proposals in Wax Seal Queue.')]));

  $('recallBar')!.classList.toggle('hidden', !S.recall);
  if (S.recall) txt('recallText', `Recall window: ${S.recall.left}s (${S.recall.label})`);

  void import('./spire-canvas.js').then((m) => m.drawSpire($<HTMLCanvasElement>('spireCanvas'), {
    xp: S.spire.clarity_xp, clears: S.clears, rank, purityPct: S.deckPurityPct,
    attunementPct: S.persona.styleAttunementPct, reducedMotion: document.body.dataset['reducedMotion'] === 'true',
  }));
}

const act = (name: string) => void modals().then((m) => m.runAction(name, S, host));
const openQuiet = () => void modals().then((m) => m.openQuietSpire({
  rank: S.spire.rank_key || 'Dawnlight', xp: S.spire.clarity_xp, clears: S.clears,
  purityPct: S.deckPurityPct, attunementPct: S.persona.styleAttunementPct, jokers: S.jokers, queue: S.queue,
}));
const openPal = (q = '') => void modals().then((m) => m.openPalette({ act, setTab, undo: () => $('recallUndoBtn')?.click(), quiet: openQuiet }, q));

for (const [id, k] of [['toggleMotionBtn', 'reducedMotion'], ['toggleHudBtn', 'hideHud'], ['toggleContrastBtn', 'highContrast']] as const) {
  $(id)!.onclick = () => {
    const next = document.body.dataset[k] !== 'true';
    document.body.dataset[k] = String(next); $(id)!.setAttribute('aria-pressed', String(next));
    if (k === 'reducedMotion') render();
  };
}
$('quietSpireBtn')!.onclick = openQuiet;
$('closeQuietBtn')!.onclick = () => $<HTMLDialogElement>('quietDialog')?.close();
$('paletteBtn')!.onclick = () => openPal();
$<HTMLInputElement>('paletteInput')!.oninput = (e) => openPal((e.target as HTMLInputElement).value);
$('recallUndoBtn')!.onclick = () => { if (!S.recall) return; if (S.timer) clearInterval(S.timer); const fn = S.recall.undo; S.recall = null; fn(); render(); };
document.querySelectorAll<HTMLElement>('[data-act]').forEach((b) => { b.onclick = () => act(b.dataset['act']!); });
document.querySelectorAll<HTMLElement>('[data-tab]').forEach((b) => { b.onclick = () => setTab(b.dataset['tab'] as ArenaTab); });

document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPal(); return; }
  if (e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]') || /INPUT|TEXTAREA|SELECT/.test((e.target as HTMLElement | null)?.tagName || '')) return;
  const k = e.key.toLowerCase(), maxIdx = Math.max(0, visHand().length - 1);
  if (k >= '1' && k <= '5') { S.sel = Math.min(maxIdx, Number(k) - 1); render(); }
  else if (k === 'j' || k === 'k') { S.sel = Math.max(0, Math.min(maxIdx, S.sel + (k === 'j' ? 1 : -1))); render(); }
  else if (k === 'z') $('recallUndoBtn')?.click();
  else if (ACT_KEYS[k]) act(ACT_KEYS[k]);
});

async function bootstrap(): Promise<void> {
  const [spire, hand, cal, contactsR, personaR, purityR, scr, app] = await Promise.all(
    ['spire', 'hand', 'calendar', 'contacts', 'persona', 'deck-purity', 'scrolls', 'approvals'].map((p) => apiJson<Record<string, unknown>>(`/api/${p}`)),
  );
  if (!spire) {
    const { DEMO } = await import('./demo.js');
    Object.assign(S, { ...DEMO, jokers: [...DEMO.persona.activeJokers], queue: [], demoMode: true });
  }
  if (typeof spire?.['clarity_xp'] === 'number') S.spire = spire as ArenaHostState['spire'];
  if (hand?.['hand']) S.hand = hand['hand'] as HandItem[];
  if (cal?.['events']) S.events = cal['events'] as CalEvent[];
  S.slots = (cal?.['slots'] as SlotItem[] | undefined)?.length ? (cal!['slots'] as SlotItem[]) : S.slots.length ? S.slots : deriveOpenSlots(S.events.map((e) => ({ startAt: e.start_at, endAt: e.end_at, busyStatus: e.busy_status })));
  if (contactsR?.['contacts']) S.contacts = (contactsR['contacts'] as Array<DemoContact & { threadCount?: number; lastContactAt?: string }>).map((c) => ({ ...c, replyCount: c.replyCount ?? c.threadCount ?? 0, lastReplyAt: c.lastReplyAt ?? c.lastContactAt ?? '' }));
  const p = personaR?.['persona'] as Record<string, unknown> | undefined;
  if (p) {
    if (typeof p['initiativesMd'] === 'string') S.persona.initiatives = p['initiativesMd'].split(/\r?\n/).map((l) => l.replace(/^[-*]\s+/, '').trim()).filter(Boolean);
    if (typeof p['styleAttunementPct'] === 'number') S.persona.styleAttunementPct = p['styleAttunementPct'];
    if (Array.isArray(p['activeJokers']) && p['activeJokers'].length) S.jokers = (p['activeJokers'] as string[]).slice(0, 3);
    if (Array.isArray(p['restDays'])) S.persona.restDays = p['restDays'] as string[];
  }
  if (typeof purityR?.['deckPurityPct'] === 'number') S.deckPurityPct = purityR['deckPurityPct'];
  if (scr?.['scrolls']) S.scrolls = scr['scrolls'] as ScrollItem[];
  if (app?.['queue']) S.queue = (app['queue'] as Array<{ id: string; kind: string; title: string; state: string; digest_sha256?: string }>).map((q): QueueItem => ({ id: q.id, kind: q.kind, title: q.title, state: q.state, digestShort: String(q.digest_sha256 || '').slice(0, 8) }));
  render();
}
void bootstrap();
