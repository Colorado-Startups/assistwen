import { formatSlotLabel } from './chrono.js';
import type { CalEvent, DemoContact, DemoFocusCharter, DemoNoiseSender, HandItem, ScrollItem, SlotItem } from './demo.js';

export type ArenaTab = 'hand' | 'chrono' | 'contacts' | 'style' | 'scrolls';

export interface QueueItem {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly state: string;
  readonly digestShort: string;
}

export interface ArenaHostState {
  spire: { clarity_xp: number; rank_key: string; streak_days: number; accuracy_shield: number; culls_count: number };
  ownerDomain: string;
  hand: HandItem[];
  events: CalEvent[];
  slots: SlotItem[];
  scrolls: ScrollItem[];
  contacts: DemoContact[];
  persona: { brevity: number; warmth: number; directness: number; initiatives: string[]; styleAttunementPct: number; restDays: string[] };
  deckPurityPct: number;
  noiseSenders: DemoNoiseSender[];
  focusCharters: DemoFocusCharter[];
  jokers: string[];
  queue: QueueItem[];
  sel: number;
  clears: number;
  chain: number;
  combo: { label: string; chips: number; mult: number; xp: number } | null;
  tab: ArenaTab;
  recall: { left: number; label: string; undo: () => void } | null;
  timer: ReturnType<typeof setInterval> | null;
}

export interface ArenaHostApi {
  post: (path: string, body: unknown) => Promise<unknown>;
  setTab: (tab: ArenaTab) => void;
  render: () => void;
}

const RANKS: Array<[number, string]> = [
  [2400, 'Radiant Spire'],
  [1800, 'Suncrest'],
  [1200, 'Starlight'],
  [700, 'Silverglass'],
  [300, 'Lantern'],
  [0, 'Dawnlight'],
];

const JOKER_IDS = [
  'dawn_shield',
  'vip_beacon',
  'chrono_glass',
  'scroll_binder',
  'sweep_lantern',
  'radiant_spire',
  'voice_mirror',
];

function rankForXp(xp: number): string {
  return RANKS.find(([min]) => xp >= min)?.[1] ?? 'Dawnlight';
}

export function burst(S: ArenaHostState, label: string, base: number, m0: number, kind?: string): () => void {
  const px = S.spire.clarity_xp;
  const pr = S.spire.rank_key;
  const pc = S.chain;
  const pco = S.combo;
  const j = S.jokers;
  S.chain += 1;
  const chips =
    base +
    (kind === 'reply' ? (j.includes('vip_beacon') ? 10 : 0) + (j.includes('voice_mirror') ? 12 : 0) : 0) +
    (kind === 'cull' && j.includes('sweep_lantern') ? 15 : 0);
  let mult =
    m0 +
    Math.min(4, S.chain - 1) * 0.5 +
    (kind === 'chrono' && j.includes('chrono_glass') ? 0.5 : 0) +
    (kind === 'scroll' && j.includes('scroll_binder') ? 0.5 : 0);
  if (S.clears >= 4 && j.includes('radiant_spire')) mult = Math.max(mult, 3);
  const xp = Math.round(chips * mult);
  S.spire.clarity_xp += xp;
  S.spire.rank_key = rankForXp(S.spire.clarity_xp);
  S.combo = { label, chips, mult, xp };
  return () => {
    S.spire.clarity_xp = px;
    S.spire.rank_key = pr;
    S.combo = pco;
    if (S.spire.accuracy_shield > 0) {
      S.spire.accuracy_shield -= 1;
      S.chain = pc;
    } else {
      S.chain = 0;
    }
  };
}

export function recall(S: ArenaHostState, host: ArenaHostApi, label: string, undo: () => void): void {
  if (S.timer) clearInterval(S.timer);
  S.recall = { left: 10, label, undo };
  S.timer = setInterval(() => {
    if (!S.recall) return;
    if (--S.recall.left <= 0) {
      if (S.timer) clearInterval(S.timer);
      S.recall = null;
    }
    host.render();
  }, 1000);
}

export async function queueAction(
  S: ArenaHostState,
  host: ArenaHostApi,
  kind: string,
  title: string,
  payloadText: string,
  cLabel = 'Wax Seal',
  chips = 25,
  mult = 1.5,
  bKind?: string,
  extraUndo?: () => void,
): Promise<void> {
  let d = 'digest-local';
  if (crypto.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payloadText));
    d = Array.from(new Uint8Array(buf))
      .slice(0, 4)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  const id = `q_${Date.now()}`;
  const undoScore = burst(S, cLabel, chips, mult, bKind);
  S.queue.unshift({ id, kind, title, state: 'pending', digestShort: d });
  recall(S, host, title, () => {
    S.queue = S.queue.filter((x) => x.id !== id);
    undoScore();
    extraUndo?.();
  });
  void host.post('/api/triage', { kind, title, payloadText });
  host.render();
}

export function swapJoker(S: ArenaHostState, host: ArenaHostApi, index: number): void {
  const id = S.jokers[index] ?? 'dawn_shield';
  const avail = JOKER_IDS.filter((j) => j === id || !S.jokers.includes(j));
  S.jokers[index] = avail[(avail.indexOf(id) + 1) % avail.length] ?? id;
  void host.post('/api/jokers', { jokers: S.jokers });
  host.render();
}

export function runAction(name: string, S: ArenaHostState, host: ArenaHostApi): void {
  const cur = S.hand[S.sel];
  if (name === 'seal' && cur) {
    const idx = S.sel;
    const rem = S.hand.splice(idx, 1)[0]!;
    S.sel = Math.min(idx, Math.max(0, S.hand.length - 1));
    S.clears += 1;
    const fullHouse = S.clears >= 5 && S.hand.length === 0;
    const undoScore = burst(S, fullHouse ? 'Radiant Full House' : 'Clean Clear', fullHouse ? 60 : 25, fullHouse ? 3 : 1);
    recall(S, host, `Seal ${rem.subject}`, () => {
      S.hand.splice(idx, 0, rem);
      S.sel = idx;
      S.clears = Math.max(0, S.clears - 1);
      undoScore();
    });
    host.render();
  } else if (name === 'reply' && cur) {
    openRapidReply({
      card: cur,
      initiatives: S.persona.initiatives,
      attunementPct: S.persona.styleAttunementPct,
      onStage: (res) => {
        const prev = S.persona.styleAttunementPct;
        S.persona.styleAttunementPct = res.nextAttunementPct;
        if (res.nextAttunementPct !== prev) {
          void host.post('/api/persona', { styleAttunementPct: res.nextAttunementPct });
        }
        void queueAction(S, host, 'reply', res.title, res.payloadText, 'Swift Reply', 30, 1.5, 'reply', () => {
          S.persona.styleAttunementPct = prev;
        });
      },
    });
  } else if (name === 'chrono' && S.slots[0]) {
    void queueAction(
      S,
      host,
      'calendar',
      `Invite: ${formatSlotLabel(S.slots[0].startAt, S.slots[0].endAt)}`,
      `${cur?.subject ?? 'Focus'} @ ${S.slots[0].startAt}`,
      'Time-Turner',
      40,
      2,
      'chrono',
    );
  } else if (name === 'scroll' && S.scrolls[0]) {
    void queueAction(
      S,
      host,
      'scroll',
      `Attach ${S.scrolls[0].name}`,
      `Scroll ${S.scrolls[0].name}`,
      'Scroll Binder',
      25,
      1.5,
      'scroll',
    );
  } else if (name === 'cull') {
    const ph = S.hand.slice();
    const pc = S.spire.culls_count;
    const pp = S.deckPurityPct;
    const undoScore = burst(S, 'Cull Storm', 40, 1.5, 'cull');
    S.hand = ph.filter((c) => c.sender_class !== 'newsletter');
    S.sel = 0;
    S.spire.culls_count += 1;
    S.deckPurityPct = Math.min(100, pp + 5);
    recall(S, host, 'Cull Storm Sweep', () => {
      S.hand = ph;
      S.spire.culls_count = pc;
      S.deckPurityPct = pp;
      undoScore();
    });
    host.render();
  } else if (name === 'unsub' && cur) {
    void queueAction(
      S,
      host,
      'unsubscribe',
      `Unsubscribe proposal: ${cur.from_addr}`,
      `List-Unsubscribe target: ${cur.from_addr}`,
      'Deck Thinning',
      50,
      1.5,
      'cull',
    );
  }
}

export async function mountArenaTab(tab: ArenaTab, mount: HTMLElement | null, S: ArenaHostState, host: ArenaHostApi): Promise<void> {
  if (!mount || tab === 'hand') return;
  const cur = S.hand[S.sel];
  if (tab === 'chrono') {
    const { mountChronoGrid } = await import('./chrono-grid.js');
    mountChronoGrid(
      mount,
      { events: S.events, slots: S.slots, focusCharters: S.focusCharters, ownerDomain: S.ownerDomain },
      {
        onProposeSlot: (s) =>
          void queueAction(
            S,
            host,
            'calendar',
            `Schedule: ${formatSlotLabel(s.startAt, s.endAt)}`,
            `${cur?.subject ?? 'Focus'} @ ${s.startAt}`,
            'Time-Turner',
            40,
            2,
            'chrono',
          ),
        onProtectFocus: (id) => {
          S.focusCharters = S.focusCharters.map((c) => (c.id === id ? { ...c, protected: !c.protected } : c));
          recall(S, host, `Focus ${id}`, burst(S, 'Focus Shield', 20, 1.5));
          void host.post('/api/persona', { initiativesMd: S.persona.initiatives.map((x) => `- ${x}`).join('\n') });
          host.render();
        },
      },
    );
  } else if (tab === 'contacts') {
    const { mountContactsHub } = await import('./contacts-hub.js');
    mountContactsHub(
      mount,
      { contacts: S.contacts },
      {
        onToggleVip: (addr, vipTier) => {
          const prev = S.contacts;
          const undo = burst(S, 'VIP Beacon', 20, 1.5, 'reply');
          S.contacts = prev.map((c) => (c.email === addr ? { ...c, vipTier } : c));
          recall(S, host, `VIP ${addr}`, () => {
            S.contacts = prev;
            undo();
          });
          void host.post('/api/contacts', { addr, vipTier });
          host.render();
        },
        onFilterSender: (addr) => {
          const idx = S.hand.findIndex((h) => h.from_addr.toLowerCase().includes(addr.toLowerCase()));
          if (idx >= 0) S.sel = idx;
          host.setTab('hand');
        },
      },
    );
  } else if (tab === 'style') {
    const { mountStyleQuest } = await import('./style-quest.js');
    mountStyleQuest(
      mount,
      { persona: S.persona, deckPurityPct: S.deckPurityPct, noiseSenders: S.noiseSenders },
      {
        onSavePersona: (p) => {
          const prev = { ...S.persona };
          const undo = burst(S, 'Voice Mirror', 30, 1.5);
          S.persona = {
            ...prev,
            brevity: p.brevity,
            warmth: p.warmth,
            directness: p.directness,
            initiatives: [...p.initiatives],
            styleAttunementPct: p.styleAttunementPct,
          };
          recall(S, host, 'Save persona', () => {
            S.persona = prev;
            undo();
          });
          void host.post('/api/persona', {
            initiativesMd: p.initiatives.map((x) => `- ${x}`).join('\n'),
            styleMd: p.styleSummary,
            styleAttunementPct: p.styleAttunementPct,
          });
          host.render();
        },
        onCullSender: (addr) => {
          const ps = S.noiseSenders.slice();
          const pp = S.deckPurityPct;
          const pc = S.spire.culls_count;
          const ph = S.hand.slice();
          const low = addr.toLowerCase();
          S.noiseSenders = ps.filter((s) => s.addr.toLowerCase() !== low);
          S.hand = ph.filter((h) => h.from_addr.toLowerCase() !== low);
          S.spire.culls_count += 1;
          S.deckPurityPct = Math.min(100, pp + 8);
          void queueAction(
            S,
            host,
            'unsubscribe',
            `Cull sender: ${addr}`,
            `List-Unsubscribe target: ${addr}`,
            'Cull Storm',
            50,
            1.5,
            'cull',
            () => {
              S.noiseSenders = ps;
              S.deckPurityPct = pp;
              S.spire.culls_count = pc;
              S.hand = ph;
            },
          );
        },
      },
    );
  } else if (tab === 'scrolls') {
    const { mountScrollDrawer } = await import('./scroll-drawer.js');
    mountScrollDrawer(
      mount,
      { scrolls: S.scrolls, recipients: cur ? [cur.from_addr] : [], ownerDomain: S.ownerDomain },
      {
        onAttachScroll: (sc) =>
          void queueAction(
            S,
            host,
            'scroll',
            `Attach ${sc.name}`,
            `Scroll ${sc.provider}:${sc.file_id ?? sc.fileId ?? sc.name} for ${cur?.from_addr ?? 'draft'}`,
            'Scroll Binder',
            25,
            1.5,
            'scroll',
          ),
      },
    );
  }
}

export interface ReplyVoiceInput {
  readonly subject?: string;
  readonly body: string;
  readonly initiatives?: readonly string[];
  readonly maxSentences?: number;
  readonly maxChars?: number;
}

export interface ReplyVoiceIssue {
  readonly code: string;
  readonly message: string;
}

export interface ReplyVoiceResult {
  readonly ok: boolean;
  readonly issues: readonly ReplyVoiceIssue[];
  readonly sentenceCount: number;
  readonly charCount: number;
  readonly matchedKeywords: readonly string[];
}

export interface QuietSpireSummary {
  readonly rank: string;
  readonly xp: number;
  readonly clears: number;
  readonly purityPct: number;
  readonly attunementPct: number;
  readonly jokers: readonly string[];
  readonly queue: ReadonlyArray<{ readonly kind: string; readonly title: string; readonly state: string }>;
}

export interface RapidReplyCard {
  readonly subject: string;
  readonly from_addr: string;
  readonly body_text?: string;
}

export interface RapidReplyOptions {
  readonly card: RapidReplyCard;
  readonly initiatives: readonly string[];
  readonly attunementPct: number;
  readonly onStage: (res: {
    readonly title: string;
    readonly payloadText: string;
    readonly nextAttunementPct: number;
    readonly acceptedUnedited: boolean;
  }) => void;
}

const BANNED_CLICHES = [
  'synergy',
  'circle back',
  'touch base',
  'loop in',
  'per my last email',
  'hope this finds you well',
  'move the needle',
  'low-hanging fruit',
  'game-changer',
  'game changer',
  'bandwidth',
  'deep dive',
  'leverage',
  'win-win',
  'revolutionary',
  'disruptive',
  'crush it',
  'hypergrowth',
] as const;

const URL_RE = new RegExp(`https?:${String.fromCharCode(47, 47)}\\S+`, 'gi');

export function countReplySentences(body: string): number {
  const trimmed = body.trim();
  if (!trimmed) return 0;
  const normalized = trimmed
    .replace(URL_RE, 'url')
    .replace(/\b(?:mr|mrs|ms|dr|prof|sr|jr|vs|etc|inc|ltd|e\.g|i\.e|a\.m|p\.m)\./gi, (m) => m.slice(0, -1))
    .replace(/(\d)\.(\d)/g, '$1$2');
  const parts = normalized
    .split(/[.!?]+(?:\s+|$)/)
    .map((s) => s.trim())
    .filter((s) => /[a-z0-9]/i.test(s));
  return parts.length > 0 ? parts.length : 1;
}

export function checkReplyVoice(input: ReplyVoiceInput): ReplyVoiceResult {
  const issues: ReplyVoiceIssue[] = [];
  const body = input.body || '';
  const trimmed = body.trim();
  const fullText = `${input.subject ?? ''}\n${body}`;
  const emDash = String.fromCharCode(0x2014);
  const enDash = ` ${String.fromCharCode(0x2013)} `;

  if (!trimmed) {
    issues.push({ code: 'empty', message: 'Write a reply draft before staging.' });
  }
  if (fullText.includes(emDash)) {
    issues.push({ code: 'em_dash', message: 'Remove Unicode em dash.' });
  }
  if (fullText.includes(enDash)) {
    issues.push({ code: 'en_dash', message: 'Remove spaced en dash.' });
  }
  if (/\[image:/i.test(fullText) || /Reference\//i.test(fullText)) {
    issues.push({ code: 'internal_marker', message: 'Remove internal [image: or Reference/ marker.' });
  }

  const lower = body.toLowerCase();
  for (const phrase of BANNED_CLICHES) {
    if (lower.includes(phrase)) {
      issues.push({ code: 'corporate_cliche', message: `Replace corporate cliche or hype: "${phrase}".` });
      break;
    }
  }

  const maxSentences = Math.max(1, Math.floor(input.maxSentences ?? 3));
  const sentenceCount = countReplySentences(body);
  if (sentenceCount > maxSentences) {
    issues.push({
      code: 'sentence_budget',
      message: `Draft has ${sentenceCount} sentences; keep to ${maxSentences} max.`,
    });
  }

  const maxChars = Math.max(40, Math.floor(input.maxChars ?? 600));
  if (trimmed.length > maxChars) {
    issues.push({
      code: 'max_length',
      message: `Draft is ${trimmed.length} chars; trim to ${maxChars} chars max.`,
    });
  }

  const bangCount = (body.match(/!/g) ?? []).length;
  if (/[!?]{2,}/.test(body) || bangCount > 1) {
    issues.push({ code: 'hype_punctuation', message: 'Keep tone calm (max one exclamation mark).' });
  }

  const matchedKeywords: string[] = [];
  for (const init of input.initiatives ?? []) {
    const words = init.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
    for (const w of words) {
      if (fullText.toLowerCase().includes(w) && !matchedKeywords.includes(w)) {
        matchedKeywords.push(w);
      }
    }
  }

  return {
    ok: issues.length === 0,
    issues,
    sentenceCount,
    charCount: trimmed.length,
    matchedKeywords,
  };
}

export function computeAttunement(prevPct: number, acceptedUnedited: boolean): number {
  const base = Number.isFinite(prevPct) ? Math.max(0, Math.min(100, Math.round(prevPct))) : 80;
  const target = acceptedUnedited ? 100 : 0;
  const ema = Math.round(base * 0.85 + target * 0.15);
  if (acceptedUnedited) return base >= 100 ? 100 : Math.min(100, Math.max(base + 1, ema));
  return base <= 0 ? 0 : Math.max(0, Math.min(base - 1, ema));
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

export type PaletteCommand = readonly [string, () => void];

export interface PaletteActions {
  readonly act: (name: string) => void;
  readonly setTab: (tab: 'hand' | 'chrono' | 'contacts' | 'style' | 'scrolls') => void;
  readonly undo: () => void;
  readonly quiet: () => void;
}

export function openPalette(actions: PaletteActions, q = ''): void {
  const dlg = document.getElementById('paletteDialog') as HTMLDialogElement | null;
  const list = document.getElementById('paletteList');
  if (!dlg || !list) return;
  const commands: PaletteCommand[] = [
    ['Seal card (E)', () => actions.act('seal')],
    ['Coach Rapid-Reply (R)', () => actions.act('reply')],
    ['Schedule Chrono slot (S)', () => actions.act('chrono')],
    ['Attach Drive Scroll (C)', () => actions.act('scroll')],
    ['Cull newsletter storm (F)', () => actions.act('cull')],
    ['Propose unsubscribe (U)', () => actions.act('unsub')],
    ['Open Chrono-Grid', () => actions.setTab('chrono')],
    ['Open Contacts Hub', () => actions.setTab('contacts')],
    ['Open Style & Prune Quest', () => actions.setTab('style')],
    ['Open Drive + iWork Scrolls', () => actions.setTab('scrolls')],
    ['Recall undo (Z)', () => actions.undo()],
    ['Quiet Spire report', () => actions.quiet()],
  ];
  const rows = commands
    .filter(([lbl]) => lbl.toLowerCase().includes(q.toLowerCase()))
    .map(([lbl, fn]) => {
      const b = el('button', 'hand-card', lbl);
      b.type = 'button';
      b.addEventListener('click', () => {
        dlg.close();
        fn();
      });
      return b;
    });
  list.replaceChildren(...rows);
  if (!dlg.open) dlg.showModal();
}

export function openQuietSpire(info: QuietSpireSummary): void {
  const dlg = document.getElementById('quietDialog') as HTMLDialogElement | null;
  const summary = document.getElementById('quietSummary');
  const details = document.getElementById('quietDetails');
  if (!dlg || !summary || !details) return;
  summary.textContent =
    `Rank: ${info.rank} | XP: ${info.xp} | Cleared: ${info.clears} | Purity: ${info.purityPct}% | Attunement: ${info.attunementPct}% | Queued: ${info.queue.length}`;
  const jokerLine = `Active Jokers: ${info.jokers.join(', ') || 'none'}`;
  const queueLines = info.queue.length
    ? info.queue.map((q) => `- [${q.kind}] ${q.title} (${q.state})`).join('\n')
    : 'Inbox triage calm. Zero unapproved sends.';
  details.textContent = `${jokerLine}\n\n${queueLines}`;
  if (!dlg.open) dlg.showModal();
}

function buildMoveDraft(move: string, card: RapidReplyCard, initiatives: readonly string[]): string {
  const focusNote = initiatives[0] ? ` Keeping ${initiatives[0]} on track.` : '';
  if (move === 'no') {
    return `Thanks for reaching out on ${card.subject}. I am passing on this right now to protect focus.${focusNote}`;
  }
  if (move === 'redirect') {
    return `Thanks for sending ${card.subject}. Please route this to the team lead so it moves forward cleanly.`;
  }
  if (move === 'boundary') {
    return `Received ${card.subject}. I will review this during my next focus block and reply by tomorrow.`;
  }
  return `Confirmed on ${card.subject}. I will follow up with the next step shortly.${focusNote}`;
}

export function openRapidReply(opts: RapidReplyOptions): void {
  const dlg = document.getElementById('replyDialog') as HTMLDialogElement | null;
  const meta = document.getElementById('replyMeta');
  const input = document.getElementById('replyDraftInput') as HTMLTextAreaElement | null;
  const status = document.getElementById('replyVoiceStatus');
  const stageBtn = document.getElementById('replyStageBtn') as HTMLButtonElement | null;
  const closeBtn = document.getElementById('closeReplyBtn');
  if (!dlg || !meta || !input || !status || !stageBtn) return;

  let edited = false;
  meta.textContent = `To: ${opts.card.from_addr} | Re: ${opts.card.subject}`;
  input.value = buildMoveDraft('yes', opts.card, opts.initiatives);

  const refreshGate = () => {
    const res = checkReplyVoice({
      subject: `Re: ${opts.card.subject}`,
      body: input.value,
      initiatives: opts.initiatives,
    });
    const nextPct = computeAttunement(opts.attunementPct, !edited);
    if (res.ok) {
      status.className = 'pill shield';
      status.textContent = `Voice Gate OK (${res.sentenceCount} sentences, ${res.charCount} chars, Attunement -> ${nextPct}%)`;
      stageBtn.disabled = false;
    } else {
      status.className = 'alert-banner';
      status.textContent = res.issues.map((i) => i.message).join(' ');
      stageBtn.disabled = true;
    }
  };

  input.oninput = () => {
    edited = true;
    refreshGate();
  };

  dlg.querySelectorAll<HTMLElement>('[data-move]').forEach((btn) => {
    btn.onclick = () => {
      edited = false;
      input.value = buildMoveDraft(btn.dataset['move'] ?? 'yes', opts.card, opts.initiatives);
      refreshGate();
    };
  });

  if (closeBtn) {
    closeBtn.onclick = () => dlg.close();
  }

  stageBtn.onclick = () => {
    const gate = checkReplyVoice({
      subject: `Re: ${opts.card.subject}`,
      body: input.value,
      initiatives: opts.initiatives,
    });
    if (!gate.ok) return;
    const acceptedUnedited = !edited;
    const nextAttunementPct = computeAttunement(opts.attunementPct, acceptedUnedited);
    dlg.close();
    opts.onStage({
      title: `Reply draft: ${opts.card.subject}`,
      payloadText: `To: ${opts.card.from_addr}\nSubject: Re: ${opts.card.subject}\n\n${input.value.trim()}`,
      nextAttunementPct,
      acceptedUnedited,
    });
  };

  refreshGate();
  if (!dlg.open) dlg.showModal();
}
