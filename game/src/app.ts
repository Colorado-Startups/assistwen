import { computeLoadPct, formatSlotLabel, findExternalRecipients, deriveOpenSlots } from './chrono.js';
import type { CalEvent, DemoContact, DemoFocusCharter, DemoNoiseSender, HandItem, ScrollItem, SlotItem } from './demo.js';
import type { ArenaHostState, ArenaTab, QueueItem } from './hud-modals.js';

const S: ArenaHostState = {
  spire: { clarity_xp: 0, rank_key: 'Dawnlight', streak_days: 1, accuracy_shield: 1, culls_count: 0 },
  ownerDomain: 'example.com',
  hand: [], events: [], slots: [], scrolls: [], contacts: [],
  persona: { brevity: 3, warmth: 3, directness: 3, initiatives: [], styleAttunementPct: 80, restDays: [] },
  deckPurityPct: 100, noiseSenders: [], focusCharters: [],
  jokers: ['dawn_shield', 'vip_beacon', 'chrono_glass'],
  queue: [], sel: 0, clears: 0, chain: 0, combo: null, tab: 'hand',
  senderFilter: null, demoMode: false, authMode: 'unauthenticated', csrfToken: null, apiError: null, recall: null, timer: null,
};

const D = document, $ = <T extends HTMLElement = HTMLElement>(id: string) => D.getElementById(id) as T | null;
const txt = (id: string, v: string) => { const n = $(id); if (n) n.textContent = v; };
const el = <K extends keyof HTMLElementTagNameMap>(t: K, c: string, s?: string) => { const n = document.createElement(t); if (c) n.className = c; if (s !== undefined) n.textContent = s; return n; };
const btn = (c: string, t: string, f: () => void) => { const b = el('button', c, t); b.type = 'button'; b.onclick = f; return b; };
const mod = () => import('./hud-modals.js');
type RR<T> = { ok: true; data: T } | { ok: false; status: number; auth: boolean };
async function req<T = Record<string, unknown>>(p: string, o?: RequestInit): Promise<RR<T>> {
  const w = o?.method === 'POST' || o?.method === 'DELETE', h = new Headers(o?.headers);
  if (w && S.csrfToken) h.set('x-assistwen-csrf', S.csrfToken);
  try {
    const r = await fetch(p, { credentials: 'same-origin', ...o, headers: h });
    if (!r.ok) { const a = r.status === 401 || r.status === 403; if (w) void mod().then((m) => m.applyWriteError(S, host, p, r.status, a)); return { ok: false, status: r.status, auth: a }; }
    if (w && S.apiError) { S.apiError = null; render(); }
    return { ok: true, data: (await r.json()) as T };
  } catch { if (w) void mod().then((m) => m.applyWriteError(S, host, p, 0, false)); return { ok: false, status: 0, auth: false }; }
}
const api = async <T = Record<string, unknown>>(p: string, o?: RequestInit): Promise<T | null> => { const r = await req<T>(p, o); return r.ok ? r.data : null; };
const post = (p: string, b: unknown) => api(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
const vis = () => (S.senderFilter ? S.hand.filter((c) => c.from_addr.trim().toLowerCase() === S.senderFilter) : S.hand);
const busy = () => S.events.map((e) => ({ startAt: e.start_at, endAt: e.end_at, busyStatus: e.busy_status }));
let ck = '';
const kOf = (c?: HandItem) => (c ? `${c.message_id}|${c.from_addr}` : '');
const rm = () => { if (S.tab !== 'hand') void mod().then((m) => m.mountArenaTab(S.tab, $('arenaMount'), S, host)); };
const host = { post, setTab, render, remount: rm, reload: bootstrap };

function setTab(t: ArenaTab): void {
  S.tab = t;
  D.querySelectorAll<HTMLElement>('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset['tab'] === t)));
  $('handArena')?.classList.toggle('hidden', t !== 'hand');
  $('arenaMount')?.classList.toggle('hidden', t === 'hand');
  ck = kOf(vis()[S.sel]);
  if (t !== 'hand') rm();
  render();
}

function render(): void {
  const v = vis();
  S.sel = Math.min(S.sel, Math.max(0, v.length - 1));
  const cur = v[S.sel], rank = S.spire.rank_key || 'Dawnlight', k = kOf(cur);
  if (k !== ck) { ck = k; if (S.tab === 'scrolls' || S.tab === 'chrono') rm(); }
  for (const [id, x] of [
    ['rankBadge', rank], ['xpValue', `${S.spire.clarity_xp || 0}`], ['streakValue', `${S.spire.streak_days || 0}d`],
    ['handValue', `${Math.min(5, S.clears)}/5`], ['purityValue', `${S.deckPurityPct}%`], ['attunementValue', `${S.persona.styleAttunementPct}%`],
    ['shieldBadge', S.spire.accuracy_shield > 0 ? `Dawn Shield ${S.spire.accuracy_shield}` : 'Shield Spent'],
    ['stormLabel', v.length ? `${v.length} cards active` : 'Inbox Zero Cleared'],
    ['detailSubject', cur ? cur.subject : 'Inbox Zero Achieved'],
    ['detailMeta', cur ? `From ${cur.from_addr} | Thread ${cur.thread_key}` : 'Press Quiet Spire or wait for new mail.'],
    ['detailBody', cur ? (cur.body_text || 'Headers synced. Open app for full text.') : ''],
  ] as const) txt(id, x);

  const u = $('sessionBtn'); if (u) u.textContent = S.authMode === 'live' ? 'Sign out' : S.authMode === 'demo' ? 'Demo' : 'Sign in';
  const cb = $('comboBanner'); if (cb) { cb.classList.toggle('hidden', !S.combo); if (S.combo) cb.textContent = `${S.combo.label}: ${S.combo.chips} x ${S.combo.mult.toFixed(1)} = +${S.combo.xp} XP`; }
  $('hudToast')?.classList.toggle('hidden', !S.apiError); if (S.apiError) txt('hudToast', S.apiError);
  const fb = $('filterBar'); if (fb) { fb.classList.toggle('hidden', !S.senderFilter); if (S.senderFilter) fb.replaceChildren(el('span', 'pill shield', `Filtered: ${S.senderFilter}`), btn('btn-ghost', 'Clear', () => { S.senderFilter = null; S.sel = 0; render(); })); }
  $('jokerStrip')?.replaceChildren(...S.jokers.slice(0, 3).map((id, i) => btn('joker-slot', id.replace(/_/g, ' '), () => void mod().then((m) => m.swapJoker(S, host, i)))), el('span', 'pill shield', `Chain ${S.chain} | ${(1 + Math.min(4, S.chain) * 0.5).toFixed(1)}x`));
  const cards = v.map((c, i) => {
    const b = btn('hand-card', '', () => { S.sel = i; render(); });
    b.setAttribute('role', 'option'); b.setAttribute('aria-selected', String(i === S.sel));
    b.append(el('strong', '', c.subject), el('div', 'sub', `${c.from_addr} | ${c.sender_class || 'inbox'}`));
    return b;
  });
  $('handList')!.replaceChildren(...(cards.length ? cards : [el('p', 'sub', 'Mirror Spire clear. Quiet Spire ready.')]));
  const ld = computeLoadPct(busy()), lb = $('loadBadge')!, lbr = $('loadBar')!;
  txt('loadBadge', `Load ${ld.pct}%`); lb.className = ld.overCap ? 'pill warn' : 'pill';
  lbr.style.width = `${ld.pct}%`; lbr.className = ld.overCap ? 'meter-fill over' : 'meter-fill';
  $('slotChips')!.replaceChildren(...S.slots.slice(0, 3).map((s) => btn('btn-secondary', formatSlotLabel(s.startAt, s.endAt), () => void mod().then((m) => m.queueAction(S, host, 'calendar', `Schedule: ${formatSlotLabel(s.startAt, s.endAt)}`, `${cur?.subject ?? 'Meeting'} @ ${s.startAt}`, 'Time-Turner', 40, 2, 'chrono')))));
  void import('./holocene-earth.js').then((h) => h.syncCalUi(rm));
  const ext = cur ? findExternalRecipients([cur.from_addr], S.ownerDomain) : [];
  $('leakBanner')!.classList.toggle('hidden', !ext.length);
  if (ext.length) txt('leakBanner', `External recipient domain detected: ${ext.join(', ')}`);
  $('scrollList')!.replaceChildren(...S.scrolls.map((sc) => btn('hand-card', `[${sc.provider}] ${sc.name}${sc.shared_external ? ' (External share)' : ''}`, () => void mod().then((m) => m.queueAction(S, host, 'scroll', `Attach ${sc.name}`, `Scroll ${sc.provider}:${sc.file_id} for ${cur?.from_addr ?? 'draft'}`, 'Scroll Binder', 25, 1.5, 'scroll')))));
  $('queueList')!.replaceChildren(...(S.queue.length ? S.queue.map((q) => el('div', 'hand-card', `[${q.state}] ${q.title} | ${q.digestShort}`)) : [el('p', 'sub', 'No pending proposals in Wax Seal Queue.')]));
  $('recallBar')!.classList.toggle('hidden', !S.recall);
  if (S.recall) txt('recallText', `Recall window: ${S.recall.left}s (${S.recall.label})`);
  void import('./spire-canvas.js').then((m) => m.drawSpire($<HTMLCanvasElement>('spireCanvas'), { xp: S.spire.clarity_xp, clears: S.clears, rank, purityPct: S.deckPurityPct, attunementPct: S.persona.styleAttunementPct, reducedMotion: D.body.dataset['reducedMotion'] === 'true' }));
}

const act = (name: string) => void mod().then((m) => m.runAction(name, S, host));
const oq = () => void mod().then((m) => m.openQuietSpire({ rank: S.spire.rank_key || 'Dawnlight', xp: S.spire.clarity_xp, clears: S.clears, purityPct: S.deckPurityPct, attunementPct: S.persona.styleAttunementPct, jokers: S.jokers, queue: S.queue }));
const op = (q = '') => void mod().then((m) => m.openPalette({ act, setTab, undo: () => $('recallUndoBtn')?.click(), quiet: oq }, q));

for (const [id, k] of [['toggleMotionBtn', 'reducedMotion'], ['toggleHudBtn', 'hideHud'], ['toggleContrastBtn', 'highContrast']] as const) $(id)!.onclick = () => { const n = D.body.dataset[k] !== 'true'; D.body.dataset[k] = String(n); $(id)!.setAttribute('aria-pressed', String(n)); if (k === 'reducedMotion') render(); };
$('quietSpireBtn')!.onclick = oq;
$('sessionBtn')!.onclick = () => void mod().then((m) => (S.authMode === 'live' ? m.signOutOwnerSession(S, host) : m.openAuthDialog(S, host)));
$('closeQuietBtn')!.onclick = () => $<HTMLDialogElement>('quietDialog')?.close();
$('paletteBtn')!.onclick = () => op();
$<HTMLInputElement>('paletteInput')!.oninput = (e) => op((e.target as HTMLInputElement).value);
$('recallUndoBtn')!.onclick = () => { if (!S.recall) return; if (S.timer) clearInterval(S.timer); const f = S.recall.undo; S.recall = null; f(); render(); };
D.querySelectorAll<HTMLElement>('[data-act]').forEach((b) => { b.onclick = () => act(b.dataset['act']!); });
D.querySelectorAll<HTMLElement>('[data-tab]').forEach((b) => { b.onclick = () => setTab(b.dataset['tab'] as ArenaTab); });

D.addEventListener('keydown', (e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); op(); return; } void mod().then((m) => m.handleHudKeydown(e, S, host, { act, openPal: op, undo: () => $('recallUndoBtn')?.click() })); });

async function bootstrap(): Promise<void> {
  if (new URLSearchParams(location.search).get('demo') === '1') { await (await mod()).enterDemoMode(S, host); return; }
  const sess = await req<{ csrfToken?: string }>('/api/session');
  if (sess.ok && typeof sess.data.csrfToken === 'string') S.csrfToken = sess.data.csrfToken;
  const sr = await req<typeof S.spire>('/api/spire');
  if (!sr.ok) { void mod().then((m) => m.applyBootError(S, host, sr.status, sr.auth)); return; }
  S.authMode = 'live'; S.demoMode = false; S.apiError = null;
  if (typeof sr.data.clarity_xp === 'number') S.spire = sr.data;
  const [h, cal, co, pe, pu, sc, ap] = await Promise.all('hand,calendar,contacts,persona,deck-purity,scrolls,approvals'.split(',').map((p) => api<Record<string, unknown>>(`/api/${p}`)));
  if (h?.['hand']) S.hand = h['hand'] as HandItem[];
  if (cal?.['events']) S.events = cal['events'] as CalEvent[];
  S.slots = Array.isArray(cal?.['slots']) ? (cal['slots'] as SlotItem[]) : deriveOpenSlots(busy());
  if (co?.['contacts']) S.contacts = (co['contacts'] as Array<DemoContact & { threadCount?: number; lastContactAt?: string }>).map((c) => ({ ...c, replyCount: c.replyCount ?? c.threadCount ?? 0, lastReplyAt: c.lastReplyAt ?? c.lastContactAt ?? '' }));
  const p = pe?.['persona'] as Record<string, unknown> | undefined;
  if (p) {
    if (typeof p['initiativesMd'] === 'string') S.persona.initiatives = p['initiativesMd'].split(/\r?\n/).map((l) => l.replace(/^[-*]\s+/, '').trim()).filter(Boolean);
    if (typeof p['styleAttunementPct'] === 'number') S.persona.styleAttunementPct = p['styleAttunementPct'];
    if (Array.isArray(p['activeJokers']) && p['activeJokers'].length) S.jokers = (p['activeJokers'] as string[]).slice(0, 3);
    if (Array.isArray(p['restDays'])) S.persona.restDays = p['restDays'] as string[];
  }
  if (typeof pu?.['deckPurityPct'] === 'number') S.deckPurityPct = pu['deckPurityPct'];
  if (sc?.['scrolls']) S.scrolls = sc['scrolls'] as ScrollItem[];
  if (ap?.['queue']) S.queue = (ap['queue'] as Array<{ id: string; kind: string; title: string; state: string; digest_sha256?: string }>).map((q): QueueItem => ({ id: q.id, kind: q.kind, title: q.title, state: q.state, digestShort: String(q.digest_sha256 || '').slice(0, 8) }));
  render();
}
void bootstrap();
