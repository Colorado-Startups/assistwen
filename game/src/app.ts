import { computeLoadPct, formatSlotLabel, findExternalRecipients, deriveOpenSlots } from './chrono.js';
import type { CalEvent, HandItem, ScrollItem, SlotItem } from './demo.js';

interface QueueItem {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly state: string;
  readonly digestShort: string;
}

const state: {
  spire: { clarity_xp: number; rank_key: string; streak_days: number; accuracy_shield: number; culls_count: number };
  ownerDomain: string;
  hand: HandItem[];
  events: CalEvent[];
  slots: SlotItem[];
  scrolls: ScrollItem[];
  queue: QueueItem[];
  sel: number;
  handClears: number;
  recall: { left: number; label: string; undoFn: () => void } | null;
  timer: ReturnType<typeof setInterval> | null;
  viewerLoaded: boolean;
} = {
  spire: { clarity_xp: 0, rank_key: 'Dawnlight', streak_days: 1, accuracy_shield: 1, culls_count: 0 },
  ownerDomain: 'example.com',
  hand: [],
  events: [],
  slots: [],
  scrolls: [],
  queue: [],
  sel: 0,
  handClears: 0,
  recall: null,
  timer: null,
  viewerLoaded: false,
};

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T | null;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

async function apiJson<T = Record<string, unknown>>(path: string, opts?: RequestInit): Promise<T | null> {
  try {
    const r = await fetch(path, opts);
    return r.ok ? ((await r.json()) as T) : null;
  } catch {
    return null;
  }
}

function drawSpire(): void {
  const c = $<HTMLCanvasElement>('spireCanvas');
  if (!c) return;
  const ctx = c.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, c.width, c.height);
  const g = ctx.createLinearGradient(0, 0, c.width, c.height);
  g.addColorStop(0, '#001970');
  g.addColorStop(1, '#0d9488');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.moveTo(160, 12);
  ctx.lineTo(205, 98);
  ctx.lineTo(115, 98);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#001970';
  ctx.font = '12px sans-serif';
  ctx.fillText(`XP ${state.spire.clarity_xp} | Hand ${Math.min(5, state.handClears)}/5`, 12, 22);
}

function render(): void {
  $('rankBadge')!.textContent = state.spire.rank_key || 'Dawnlight';
  $('xpValue')!.textContent = String(state.spire.clarity_xp || 0);
  $('streakValue')!.textContent = `${state.spire.streak_days || 0}d`;
  $('handValue')!.textContent = `${Math.min(5, state.handClears)}/5`;
  $('shieldBadge')!.textContent = state.spire.accuracy_shield ? 'Shield Ready' : 'Shield Spent';
  $('stormLabel')!.textContent = state.hand.length ? `${state.hand.length} cards active` : 'Inbox Zero Cleared';

  const handNodes = state.hand.map((card, i) => {
    const b = el('button', 'hand-card');
    b.type = 'button';
    b.setAttribute('role', 'option');
    b.setAttribute('aria-selected', String(i === state.sel));
    b.append(el('strong', '', card.subject), el('div', 'sub', `${card.from_addr} | ${card.sender_class || 'inbox'}`));
    b.addEventListener('click', () => {
      state.sel = i;
      render();
    });
    return b;
  });
  $('handList')!.replaceChildren(...(handNodes.length ? handNodes : [el('p', 'sub', 'Mirror Spire clear. Quiet Spire ready.')]));

  const cur = state.hand[state.sel];
  $('detailSubject')!.textContent = cur ? cur.subject : 'Inbox Zero Achieved';
  $('detailMeta')!.textContent = cur ? `From ${cur.from_addr} | Thread ${cur.thread_key}` : 'Press Quiet Spire or wait for new incoming mail.';
  $('detailBody')!.textContent = cur ? (cur.body_text || 'Headers synced. Open in desktop app for full text.') : '';

  const load = computeLoadPct(state.events.map((e) => ({ startAt: e.start_at, endAt: e.end_at, busyStatus: e.busy_status })));
  $('loadBadge')!.textContent = `Load ${load.pct}%`;
  $('loadBadge')!.className = load.overCap ? 'pill warn' : 'pill';
  $('loadBar')!.style.width = `${load.pct}%`;
  $('loadBar')!.className = load.overCap ? 'meter-fill over' : 'meter-fill';

  $('slotChips')!.replaceChildren(
    ...state.slots.slice(0, 3).map((s) => {
      const btn = el('button', 'btn-secondary', formatSlotLabel(s.startAt, s.endAt));
      btn.type = 'button';
      btn.addEventListener('click', () =>
        void queueAction('calendar', `Schedule: ${formatSlotLabel(s.startAt, s.endAt)}`, `${cur ? cur.subject : 'Meeting'} @ ${s.startAt}`),
      );
      return btn;
    }),
  );

  const ext = cur ? findExternalRecipients([cur.from_addr], state.ownerDomain) : [];
  $('leakBanner')!.classList.toggle('hidden', ext.length === 0);
  if (ext.length) $('leakBanner')!.textContent = `External recipient domain detected: ${ext.join(', ')}`;

  $('scrollList')!.replaceChildren(
    ...state.scrolls.map((sc) => {
      const b = el('button', 'hand-card', `[${sc.provider}] ${sc.name}${sc.shared_external ? ' (External share)' : ''}`);
      b.type = 'button';
      b.addEventListener('click', () =>
        void queueAction('scroll', `Attach ${sc.name}`, `Scroll ${sc.provider}:${sc.file_id} for ${cur ? cur.from_addr : 'draft'}`),
      );
      return b;
    }),
  );

  $('queueList')!.replaceChildren(
    ...(state.queue.length
      ? state.queue.map((q) => el('div', 'hand-card', `[${q.state}] ${q.title} | ${q.digestShort}`))
      : [el('p', 'sub', 'No pending proposals. Every reply, invite, or scroll enters Wax Seal Queue first.')]),
  );

  if (state.recall) {
    $('recallBar')!.classList.remove('hidden');
    $('recallText')!.textContent = `Recall window: ${state.recall.left}s (${state.recall.label})`;
  } else {
    $('recallBar')!.classList.add('hidden');
  }
  drawSpire();
}

function startRecall(label: string, undoFn: () => void): void {
  if (state.timer) clearInterval(state.timer);
  state.recall = { left: 10, label, undoFn };
  state.timer = setInterval(() => {
    if (!state.recall) return;
    state.recall.left -= 1;
    if (state.recall.left <= 0) {
      if (state.timer) clearInterval(state.timer);
      state.recall = null;
    }
    render();
  }, 1000);
}

async function digestShort(text: string): Promise<string> {
  if (!crypto.subtle) return 'digest-local';
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf))
    .slice(0, 4)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function queueAction(kind: string, title: string, payloadText: string): Promise<void> {
  const item: QueueItem = { id: `q_${Date.now()}`, kind, title, state: 'pending', digestShort: await digestShort(payloadText) };
  state.queue.unshift(item);
  startRecall(title, () => {
    state.queue = state.queue.filter((x) => x.id !== item.id);
  });
  void apiJson('/api/triage', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind, title, payloadText }) });
  render();
}

function act(name: string): void {
  const cur = state.hand[state.sel];
  if (name === 'seal' && cur) {
    const removed = state.hand.splice(state.sel, 1)[0]!;
    state.sel = Math.min(state.sel, Math.max(0, state.hand.length - 1));
    state.spire.clarity_xp += 25;
    state.handClears += 1;
    startRecall(`Seal ${removed.subject}`, () => {
      state.hand.splice(state.sel, 0, removed);
      state.spire.clarity_xp -= 25;
      state.handClears = Math.max(0, state.handClears - 1);
    });
    render();
  } else if (name === 'reply' && cur) {
    void queueAction('reply', `Reply draft: ${cur.subject}`, `To: ${cur.from_addr}\nSubject: Re: ${cur.subject}`);
  } else if (name === 'chrono' && state.slots[0]) {
    void queueAction('calendar', `Invite: ${formatSlotLabel(state.slots[0].startAt, state.slots[0].endAt)}`, `${cur ? cur.subject : 'Focus'} @ ${state.slots[0].startAt}`);
  } else if (name === 'scroll' && state.scrolls[0]) {
    void queueAction('scroll', `Attach ${state.scrolls[0].name}`, `Scroll ${state.scrolls[0].name}`);
  } else if (name === 'cull') {
    const before = state.hand.slice();
    state.hand = state.hand.filter((c) => c.sender_class !== 'newsletter');
    state.sel = 0;
    state.spire.culls_count += 1;
    state.spire.clarity_xp += 40;
    startRecall('Cull Storm Sweep', () => {
      state.hand = before;
      state.spire.culls_count -= 1;
      state.spire.clarity_xp -= 40;
    });
    render();
  } else if (name === 'unsub' && cur) {
    void queueAction('unsubscribe', `Unsubscribe proposal: ${cur.from_addr}`, `List-Unsubscribe target: ${cur.from_addr}`);
  }
}

const COMMANDS: ReadonlyArray<readonly [string, () => void]> = [
  ['Seal card (E)', () => act('seal')],
  ['Reply draft (R)', () => act('reply')],
  ['Schedule Chrono slot (S)', () => act('chrono')],
  ['Attach Drive Scroll (C)', () => act('scroll')],
  ['Cull newsletter storm (F)', () => act('cull')],
  ['Propose unsubscribe (U)', () => act('unsub')],
  ['Recall undo (Z)', () => $('recallUndoBtn')?.click()],
  ['Quiet Spire report', () => $('quietSpireBtn')?.click()],
];

function openPalette(q = ''): void {
  const dlg = $<HTMLDialogElement>('paletteDialog');
  if (!dlg) return;
  const rows = COMMANDS.filter(([lbl]) => lbl.toLowerCase().includes(q.toLowerCase())).map(([lbl, fn]) => {
    const b = el('button', 'hand-card', lbl);
    b.type = 'button';
    b.addEventListener('click', () => {
      dlg.close();
      fn();
    });
    return b;
  });
  $('paletteList')!.replaceChildren(...rows);
  if (!dlg.open) dlg.showModal();
}

$('toggleMotionBtn')!.addEventListener('click', () => {
  const next = document.body.dataset['reducedMotion'] !== 'true';
  document.body.dataset['reducedMotion'] = String(next);
  $('toggleMotionBtn')!.setAttribute('aria-pressed', String(next));
});

$('toggleHudBtn')!.addEventListener('click', () => {
  const next = document.body.dataset['hideHud'] !== 'true';
  document.body.dataset['hideHud'] = String(next);
  $('toggleHudBtn')!.setAttribute('aria-pressed', String(next));
});

$('recallUndoBtn')!.addEventListener('click', () => {
  if (!state.recall) return;
  if (state.timer) clearInterval(state.timer);
  const fn = state.recall.undoFn;
  state.recall = null;
  fn();
  render();
});

$('quietSpireBtn')!.addEventListener('click', () => {
  $('quietSummary')!.textContent = `Rank: ${state.spire.rank_key} | XP: ${state.spire.clarity_xp} | Cleared: ${state.handClears} | Queued approvals: ${state.queue.length}`;
  $('quietDetails')!.textContent = state.queue.map((q) => `- [${q.kind}] ${q.title} (${q.state})`).join('\n') || 'Inbox triage calm. Zero unapproved sends.';
  $<HTMLDialogElement>('quietDialog')?.showModal();
});
$('closeQuietBtn')!.addEventListener('click', () => $<HTMLDialogElement>('quietDialog')?.close());
$('paletteBtn')!.addEventListener('click', () => openPalette(''));
$<HTMLInputElement>('paletteInput')!.addEventListener('input', (e) => openPalette((e.target as HTMLInputElement).value));
document.querySelectorAll<HTMLElement>('[data-act]').forEach((b) =>
  b.addEventListener('click', () => {
    if (b.dataset['act']) act(b.dataset['act']);
  }),
);

document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    openPalette('');
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if ($<HTMLDialogElement>('paletteDialog')?.open || $<HTMLDialogElement>('quietDialog')?.open) return;
  const target = e.target as HTMLElement | null;
  if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
  const k = e.key.toLowerCase();
  if (k === 'j') {
    state.sel = Math.min(state.hand.length - 1, state.sel + 1);
    render();
  } else if (k === 'k') {
    state.sel = Math.max(0, state.sel - 1);
    render();
  } else if (k === 'e') act('seal');
  else if (k === 'r') act('reply');
  else if (k === 's') act('chrono');
  else if (k === 'c') act('scroll');
  else if (k === 'f') act('cull');
  else if (k === 'u') act('unsub');
  else if (k === 'z') $('recallUndoBtn')?.click();
});

async function bootstrap(): Promise<void> {
  const [spire, hand, cal, scr, app] = await Promise.all([
    apiJson<typeof state.spire>('/api/spire'),
    apiJson<{ hand?: HandItem[] }>('/api/hand'),
    apiJson<{ events?: CalEvent[]; slots?: SlotItem[] }>('/api/calendar'),
    apiJson<{ scrolls?: ScrollItem[] }>('/api/scrolls'),
    apiJson<{ queue?: Array<{ id: string; kind: string; title: string; state: string; digest_sha256?: string }> }>('/api/approvals'),
  ]);
  if (!spire) {
    const { DEMO } = await import('./demo.js');
    Object.assign(state, { ...DEMO, queue: [] });
  }
  if (spire && typeof spire.clarity_xp === 'number') state.spire = spire;
  if (hand && Array.isArray(hand.hand)) state.hand = hand.hand;
  if (cal && Array.isArray(cal.events)) state.events = cal.events;
  if (cal && Array.isArray(cal.slots) && cal.slots.length) state.slots = cal.slots;
  else if (state.slots.length === 0) {
    state.slots = deriveOpenSlots(state.events.map((e) => ({ startAt: e.start_at, endAt: e.end_at, busyStatus: e.busy_status })));
  }
  if (scr && Array.isArray(scr.scrolls)) state.scrolls = scr.scrolls;
  if (app && Array.isArray(app.queue)) {
    state.queue = app.queue.map((q) => ({
      id: q.id,
      kind: q.kind,
      title: q.title,
      state: q.state,
      digestShort: String(q.digest_sha256 || '').slice(0, 8),
    }));
  }
  render();
  if (document.body.dataset['reducedMotion'] !== 'true' && !state.viewerLoaded) {
    state.viewerLoaded = true;
    import('./glb-viewer.js').then((m) => m.mountSpireCanvas($<HTMLCanvasElement>('spireCanvas'))).catch(() => {});
  }
}
void bootstrap();
