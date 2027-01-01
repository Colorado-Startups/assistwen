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

export type AuthMode = 'live' | 'unauthenticated' | 'offline' | 'demo';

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
  senderFilter: string | null;
  demoMode: boolean;
  authMode: AuthMode;
  csrfToken: string | null;
  apiError: string | null;
  recall: { left: number; label: string; undo: () => void; commit?: () => Promise<void> } | null;
  timer: ReturnType<typeof setInterval> | null;
}

export interface ArenaHostApi {
  post: (path: string, body: unknown) => Promise<unknown>;
  setTab: (tab: ArenaTab) => void;
  render: () => void;
  remount: () => void;
  reload?: () => Promise<void>;
}

export interface BurstOptions {
  readonly isVip?: boolean;
  readonly unedited?: boolean;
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

const NOISE_CLASSES = new Set(['newsletter', 'marketing', 'list']);

function rankForXp(xp: number): string {
  return RANKS.find(([min]) => xp >= min)?.[1] ?? 'Dawnlight';
}

export function visibleHandCards(S: Pick<ArenaHostState, 'hand' | 'senderFilter'>): HandItem[] {
  if (!S.senderFilter) return S.hand;
  const f = S.senderFilter.trim().toLowerCase();
  return S.hand.filter((c) => c.from_addr.trim().toLowerCase() === f);
}

export function burst(
  S: ArenaHostState,
  label: string,
  base: number,
  m0: number,
  kind?: string,
  opts: BurstOptions = {},
): () => void {
  const px = S.spire.clarity_xp;
  const pr = S.spire.rank_key;
  const pc = S.chain;
  const pco = S.combo;
  const j = S.jokers;
  S.chain += 1;
  const chips =
    base +
    (kind === 'reply' && opts.isVip === true && j.includes('vip_beacon') ? 10 : 0) +
    (kind === 'reply' && opts.unedited === true && j.includes('voice_mirror') ? 12 : 0) +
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

let recallSeq = 0;
let commitQueue: Promise<void> = Promise.resolve();
const vipWriteSeq = new Map<string, number>();
let attunementWriteSeq = 0;
let focusWriteSeq = 0;
let personaProfileWriteSeq = 0;

function isWriteFailed(res: unknown): boolean {
  return !res || (typeof res === 'object' && (res as { ok?: unknown }).ok === false);
}

function revertXpOnly(S: ArenaHostState, xpDelta: number): void {
  if (xpDelta <= 0) return;
  S.spire.clarity_xp = Math.max(0, S.spire.clarity_xp - xpDelta);
  S.spire.rank_key = rankForXp(S.spire.clarity_xp);
}

function enqueueCommit(fn: () => Promise<void>): Promise<void> {
  const next = commitQueue.then(fn, fn);
  commitQueue = next.catch(() => {});
  return next;
}

/** Flushes any active 10-second Recall action immediately through the serialized commit queue. */
export async function flushPendingRecall(S: ArenaHostState, host?: ArenaHostApi): Promise<void> {
  if (!S.recall) {
    await commitQueue;
    return;
  }
  if (S.timer) {
    clearInterval(S.timer);
    S.timer = null;
  }
  const pending = S.recall;
  S.recall = null;
  host?.render();
  if (pending.commit) {
    await enqueueCommit(pending.commit);
  } else {
    await commitQueue;
  }
}

export function recall(
  S: ArenaHostState,
  host: ArenaHostApi,
  label: string,
  undo: () => void,
  commit?: () => Promise<void>,
): void {
  if (S.timer) {
    clearInterval(S.timer);
    S.timer = null;
  }
  if (S.recall?.commit) {
    void enqueueCommit(S.recall.commit);
  }
  S.recall = commit ? { left: 10, label, undo, commit } : { left: 10, label, undo };
  S.timer = setInterval(() => {
    if (!S.recall) return;
    if (--S.recall.left <= 0) {
      if (S.timer) {
        clearInterval(S.timer);
        S.timer = null;
      }
      const done = S.recall;
      S.recall = null;
      host.render();
      if (done.commit) {
        void enqueueCommit(done.commit);
      }
      return;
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
  burstOpts?: BurstOptions,
  extraCommit?: () => Promise<void>,
): Promise<void> {
  let d = 'digest-local';
  if (crypto.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payloadText));
    d = Array.from(new Uint8Array(buf))
      .slice(0, 4)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  recallSeq += 1;
  const tempId = `q_${Date.now()}_${recallSeq}`;
  const xpBefore = S.spire.clarity_xp;
  const undoScore = burst(S, cLabel, chips, mult, bKind, burstOpts);
  const xpAdded = S.spire.clarity_xp - xpBefore;
  S.queue.unshift({ id: tempId, kind, title, state: 'pending', digestShort: d });
  recall(
    S,
    host,
    title,
    () => {
      S.queue = S.queue.filter((x) => x.id !== tempId);
      undoScore();
      extraUndo?.();
    },
    async () => {
      if (S.demoMode) return;
      const res = (await host.post('/api/triage', { kind, title, payloadText })) as
        | { ok?: boolean; id?: string; digestSha256?: string }
        | null;
      if (isWriteFailed(res)) {
        S.queue = S.queue.filter((x) => x.id !== tempId);
        revertXpOnly(S, xpAdded);
        extraUndo?.();
        host.render();
        return;
      }
      if (typeof res?.id === 'string' && res.id.trim()) {
        const serverId = res.id.trim();
        const serverDigest = typeof res.digestSha256 === 'string' && res.digestSha256.trim()
          ? res.digestSha256.trim().slice(0, 8)
          : d;
        S.queue = S.queue.map((x) =>
          x.id === tempId ? { ...x, id: serverId, digestShort: serverDigest } : x,
        );
        host.render();
      }
      if (extraCommit) {
        await extraCommit();
      }
    },
  );
  host.render();
}

export async function swapJoker(S: ArenaHostState, host: ArenaHostApi, index: number): Promise<boolean> {
  const prev = S.jokers.slice();
  const id = prev[index] ?? 'dawn_shield';
  const avail = JOKER_IDS.filter((j) => j === id || !prev.includes(j));
  const next = prev.slice();
  next[index] = avail[(avail.indexOf(id) + 1) % avail.length] ?? id;
  if (S.demoMode) {
    S.jokers = next;
    host.render();
    return true;
  }
  const res = await host.post('/api/jokers', { jokers: next });
  if (res === null) {
    S.jokers = prev;
    host.render();
    return false;
  }
  S.jokers = next;
  host.render();
  return true;
}

export function runAction(name: string, S: ArenaHostState, host: ArenaHostApi): void {
  if (name === 'cal-hec' || name === 'cal-rec') {
    try { localStorage.setItem('assistwen_calendar_system', name === 'cal-hec' ? 'holocene' : 'roman'); } catch { /* ignore */ }
    void import('./holocene-earth.js').then((h) => h.syncCalUi(host.remount));
    return;
  }
  const visible = visibleHandCards(S);
  const cur = visible[S.sel];
  if (name === 'seal' && cur) {
    const prevSel = S.sel;
    const rawIdx = S.hand.findIndex((c) => c.message_id === cur.message_id);
    if (rawIdx < 0) return;
    const rem = S.hand.splice(rawIdx, 1)[0]!;
    const nextVisibleLen = visibleHandCards(S).length;
    S.sel = Math.min(prevSel, Math.max(0, nextVisibleLen - 1));
    S.clears += 1;
    const fullHouse = S.clears >= 5 && S.hand.length === 0;
    const undoScore = burst(S, fullHouse ? 'Radiant Full House' : 'Clean Clear', fullHouse ? 60 : 25, fullHouse ? 3 : 1);
    recall(S, host, `Seal ${rem.subject}`, () => {
      S.hand.splice(rawIdx, 0, rem);
      S.sel = prevSel;
      S.clears = Math.max(0, S.clears - 1);
      undoScore();
    });
    host.render();
  } else if (name === 'reply' && cur) {
    const isVip =
      S.contacts.some((c) => c.email.trim().toLowerCase() === cur.from_addr.trim().toLowerCase() && (c.vipTier ?? 0) > 0) ||
      cur.sender_class === 'priority';
    openRapidReply({
      card: cur,
      initiatives: S.persona.initiatives,
      attunementPct: S.persona.styleAttunementPct,
      onStage: (res) => {
        const prev = S.persona.styleAttunementPct;
        const attunementChanged = res.nextAttunementPct !== prev;
        const seq = attunementChanged ? ++attunementWriteSeq : attunementWriteSeq;
        S.persona.styleAttunementPct = res.nextAttunementPct;
        void queueAction(
          S,
          host,
          'reply',
          res.title,
          res.payloadText,
          'Swift Reply',
          30,
          1.5,
          'reply',
          () => {
            if (attunementChanged && attunementWriteSeq === seq) {
              S.persona.styleAttunementPct = prev;
            }
          },
          { isVip, unedited: res.acceptedUnedited },
          attunementChanged
            ? async () => {
                const ok = await host.post('/api/persona', { styleAttunementPct: res.nextAttunementPct });
                if (isWriteFailed(ok) && attunementWriteSeq === seq) {
                  S.persona.styleAttunementPct = prev;
                  host.render();
                }
              }
            : undefined,
        );
      },
    });
  } else if (name === 'chrono' && S.slots[0]) {
    void queueAction(
      S,
      host,
      'calendar',
      `Invite: ${formatSlotLabel(S.slots[0].startAt, S.slots[0].endAt)}`,
      `${cur?.subject ?? 'Focus'}${cur?.from_addr ? ` (${cur.from_addr})` : ''} @ ${S.slots[0].startAt}`,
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
      `Scroll ${S.scrolls[0].provider}:${S.scrolls[0].file_id ?? S.scrolls[0].name} for ${cur?.from_addr ?? 'draft'}`,
      'Scroll Binder',
      25,
      1.5,
      'scroll',
    );
  } else if (name === 'cull') {
    const ph = S.hand.slice();
    const matching = ph.filter((c) => NOISE_CLASSES.has(c.sender_class ?? ''));
    if (matching.length === 0) {
      S.apiError = 'No newsletter or marketing cards in hand to cull.';
      host.render();
      return;
    }
    const prevSel = S.sel;
    const pc = S.spire.culls_count;
    const pp = S.deckPurityPct;
    const undoScore = burst(S, 'Cull Storm', 40, 1.5, 'cull');
    S.hand = ph.filter((c) => !NOISE_CLASSES.has(c.sender_class ?? ''));
    S.sel = Math.min(prevSel, Math.max(0, visibleHandCards(S).length - 1));
    S.spire.culls_count += 1;
    S.deckPurityPct = Math.min(100, pp + 5);
    recall(S, host, 'Cull Storm Sweep', () => {
      S.hand = ph;
      S.sel = prevSel;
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
  const curCard = () => visibleHandCards(S)[S.sel];
  const cur = curCard();
  if (tab === 'chrono') {
    const { mountChronoGrid } = await import('./chrono-grid.js');
    mountChronoGrid(
      mount,
      {
        events: S.events,
        slots: S.slots,
        focusCharters: S.focusCharters,
        ownerDomain: S.ownerDomain,
        ...(cur ? { targetCard: { subject: cur.subject, fromAddr: cur.from_addr } } : {}),
      },
      {
        onProposeSlot: (s) => {
          const card = curCard();
          void queueAction(
            S,
            host,
            'calendar',
            `Schedule: ${formatSlotLabel(s.startAt, s.endAt)}`,
            `${card?.subject ?? 'Focus'}${card?.from_addr ? ` (${card.from_addr})` : ''} @ ${s.startAt}`,
            'Time-Turner',
            40,
            2,
            'chrono',
          );
        },
        onProtectFocus: (id) => {
          const prev = S.focusCharters;
          const nextCharters = prev.map((c) => (c.id === id ? { ...c, protected: !c.protected } : c));
          const initiativesMd = S.persona.initiatives.map((x) => `- ${x}`).join('\n');
          const seq = ++focusWriteSeq;
          S.focusCharters = nextCharters;
          const xpBefore = S.spire.clarity_xp;
          const undoScore = burst(S, 'Focus Shield', 20, 1.5);
          const xpAdded = S.spire.clarity_xp - xpBefore;
          recall(
            S,
            host,
            `Focus ${id}`,
            () => {
              if (focusWriteSeq === seq) {
                S.focusCharters = prev;
                if (S.tab === 'chrono') host.remount();
              }
              undoScore();
            },
            async () => {
              if (S.demoMode) return;
              const res = await host.post('/api/persona', {
                initiativesMd,
                focusCharters: nextCharters,
              });
              if (isWriteFailed(res) && focusWriteSeq === seq) {
                S.focusCharters = prev;
                revertXpOnly(S, xpAdded);
                host.render();
                if (S.tab === 'chrono') host.remount();
              }
            },
          );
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
          const key = addr.trim().toLowerCase();
          const prevTier = S.contacts.find((c) => c.email.trim().toLowerCase() === key)?.vipTier;
          const seq = (vipWriteSeq.get(key) ?? 0) + 1;
          vipWriteSeq.set(key, seq);
          const xpBefore = S.spire.clarity_xp;
          const undo = burst(S, 'VIP Beacon', 20, 1.5, 'reply', { isVip: vipTier > 0 });
          const xpAdded = S.spire.clarity_xp - xpBefore;
          S.contacts = S.contacts.map((c) => (c.email.trim().toLowerCase() === key ? { ...c, vipTier } : c));
          const restoreTier = () => {
            if (vipWriteSeq.get(key) === seq && prevTier !== undefined) {
              S.contacts = S.contacts.map((c) => (c.email.trim().toLowerCase() === key ? { ...c, vipTier: prevTier } : c));
              if (S.tab === 'contacts') host.remount();
            }
          };
          recall(
            S,
            host,
            `VIP ${addr}`,
            () => {
              restoreTier();
              undo();
            },
            async () => {
              if (S.demoMode) return;
              const res = await host.post('/api/contacts', { addr, vipTier });
              if (isWriteFailed(res) && vipWriteSeq.get(key) === seq) {
                restoreTier();
                revertXpOnly(S, xpAdded);
                host.render();
              }
            },
          );
          host.render();
        },
        onFilterSender: (addr) => {
          S.senderFilter = addr.trim().toLowerCase() || null;
          S.sel = 0;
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
          const seq = ++personaProfileWriteSeq;
          const xpBefore = S.spire.clarity_xp;
          const undo = burst(S, 'Voice Mirror', 30, 1.5);
          const xpAdded = S.spire.clarity_xp - xpBefore;
          const initiatives = [...p.initiatives];
          S.persona = {
            ...prev,
            brevity: p.brevity,
            warmth: p.warmth,
            directness: p.directness,
            initiatives,
            styleAttunementPct: p.styleAttunementPct,
          };
          recall(
            S,
            host,
            'Save persona',
            () => {
              if (personaProfileWriteSeq === seq) {
                S.persona = prev;
                if (S.tab === 'style') host.remount();
              }
              undo();
            },
            async () => {
              if (S.demoMode) return;
              const res = await host.post('/api/persona', {
                initiativesMd: initiatives.map((x) => `- ${x}`).join('\n'),
                styleMd: p.styleSummary,
                styleAttunementPct: p.styleAttunementPct,
              });
              if (isWriteFailed(res) && personaProfileWriteSeq === seq) {
                S.persona = prev;
                revertXpOnly(S, xpAdded);
                host.render();
                if (S.tab === 'style') host.remount();
              }
            },
          );
          host.render();
        },
        onCullSender: (addr) => {
          const ps = S.noiseSenders.slice();
          const pp = S.deckPurityPct;
          const pc = S.spire.culls_count;
          const ph = S.hand.slice();
          const prevSel = S.sel;
          const selectedId = visibleHandCards(S)[prevSel]?.message_id;
          const low = addr.trim().toLowerCase();
          S.noiseSenders = ps.filter((s) => s.addr.trim().toLowerCase() !== low);
          S.hand = ph.filter((h) => h.from_addr.trim().toLowerCase() !== low);
          const nextVis = visibleHandCards(S);
          const keptIdx = selectedId ? nextVis.findIndex((h) => h.message_id === selectedId) : -1;
          S.sel = keptIdx >= 0 ? keptIdx : Math.min(prevSel, Math.max(0, nextVis.length - 1));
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
              S.sel = prevSel;
              if (S.tab === 'style') host.remount();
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
        onAttachScroll: (sc) => {
          const card = curCard();
          void queueAction(
            S,
            host,
            'scroll',
            `Attach ${sc.name}`,
            `Scroll ${sc.provider}:${sc.file_id ?? sc.fileId ?? sc.name} for ${card?.from_addr ?? 'draft'}`,
            'Scroll Binder',
            25,
            1.5,
            'scroll',
          );
        },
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

function sanitizeIncomingSubject(raw: string): string {
  const emDash = String.fromCharCode(0x2014);
  const enDash = ` ${String.fromCharCode(0x2013)} `;
  return raw
    .split(emDash)
    .join('-')
    .split(enDash)
    .join(' - ')
    .replace(/\[image:/gi, '[img:')
    .replace(/Reference\//gi, 'Ref/')
    .trim();
}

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
    ['Open Hand', () => actions.setTab('hand')],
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

function buildMoveDraft(move: string, cardSubject: string, initiatives: readonly string[]): string {
  const focusNote = initiatives[0] ? ` Keeping ${initiatives[0]} on track.` : '';
  if (move === 'no') {
    return `Thanks for reaching out on ${cardSubject}. I am passing on this right now to protect focus.${focusNote}`;
  }
  if (move === 'redirect') {
    return `Thanks for sending ${cardSubject}. Please route this to the team lead so it moves forward cleanly.`;
  }
  if (move === 'boundary') {
    return `Received ${cardSubject}. I will review this during my next focus block and reply by tomorrow.`;
  }
  return `Confirmed on ${cardSubject}. I will follow up with the next step shortly.${focusNote}`;
}

export function openRapidReply(opts: RapidReplyOptions): void {
  const dlg = document.getElementById('replyDialog') as HTMLDialogElement | null;
  const meta = document.getElementById('replyMeta');
  const subjInput = document.getElementById('replySubjectInput') as HTMLInputElement | null;
  const input = document.getElementById('replyDraftInput') as HTMLTextAreaElement | null;
  const status = document.getElementById('replyVoiceStatus');
  const stageBtn = document.getElementById('replyStageBtn') as HTMLButtonElement | null;
  const closeBtn = document.getElementById('closeReplyBtn');
  if (!dlg || !meta || !input || !status || !stageBtn) return;

  const cleanSubj = sanitizeIncomingSubject(opts.card.subject);
  let edited = false;
  meta.textContent = `To: ${opts.card.from_addr}`;
  if (subjInput) subjInput.value = `Re: ${cleanSubj}`;
  input.value = buildMoveDraft('yes', cleanSubj, opts.initiatives);

  const currentSubject = () => (subjInput ? subjInput.value.trim() : `Re: ${cleanSubj}`);

  const refreshGate = () => {
    const res = checkReplyVoice({
      subject: currentSubject(),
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

  if (subjInput) {
    subjInput.oninput = () => {
      edited = true;
      refreshGate();
    };
  }
  input.oninput = () => {
    edited = true;
    refreshGate();
  };

  dlg.querySelectorAll<HTMLElement>('[data-move]').forEach((btn) => {
    btn.onclick = () => {
      edited = false;
      input.value = buildMoveDraft(btn.dataset['move'] ?? 'yes', cleanSubj, opts.initiatives);
      refreshGate();
    };
  });

  if (closeBtn) {
    closeBtn.onclick = () => dlg.close();
  }

  stageBtn.onclick = () => {
    const subj = currentSubject();
    const gate = checkReplyVoice({
      subject: subj,
      body: input.value,
      initiatives: opts.initiatives,
    });
    if (!gate.ok) return;
    const acceptedUnedited = !edited;
    const nextAttunementPct = computeAttunement(opts.attunementPct, acceptedUnedited);
    dlg.close();
    opts.onStage({
      title: `Reply draft: ${subj || cleanSubj}`,
      payloadText: `To: ${opts.card.from_addr}\nSubject: ${subj}\n\n${input.value.trim()}`,
      nextAttunementPct,
      acceptedUnedited,
    });
  };

  refreshGate();
  if (!dlg.open) dlg.showModal();
}

export async function enterDemoMode(S: ArenaHostState, host: ArenaHostApi): Promise<void> {
  const { DEMO } = await import('./demo.js');
  Object.assign(S, {
    ...DEMO,
    jokers: [...DEMO.persona.activeJokers],
    queue: [],
    demoMode: true,
    authMode: 'demo' as AuthMode,
    csrfToken: null,
    apiError: null,
  });
  host.render();
}

export async function signOutOwnerSession(S: ArenaHostState, host: ArenaHostApi): Promise<void> {
  const headers: Record<string, string> = {};
  if (S.csrfToken) headers['x-assistwen-csrf'] = S.csrfToken;
  try {
    const r = await fetch('/api/session', { method: 'DELETE', credentials: 'same-origin', headers });
    if (!r.ok) {
      S.apiError = `Sign-out failed (${r.status}). Session may still be active.`;
      host.render();
      return;
    }
  } catch {
    S.apiError = 'Network error signing out. Session may still be active.';
    host.render();
    return;
  }
  S.spire = { clarity_xp: 0, rank_key: 'Dawnlight', streak_days: 0, accuracy_shield: 0, culls_count: 0 };
  S.ownerDomain = 'example.com';
  S.persona = { brevity: 3, warmth: 3, directness: 3, initiatives: [], styleAttunementPct: 80, restDays: [] };
  S.hand = [];
  S.events = [];
  S.slots = [];
  S.scrolls = [];
  S.contacts = [];
  S.queue = [];
  S.noiseSenders = [];
  S.focusCharters = [];
  S.jokers = ['dawn_shield'];
  S.deckPurityPct = 100;
  S.senderFilter = null;
  S.sel = 0;
  S.clears = 0;
  S.chain = 0;
  S.combo = null;
  S.demoMode = false;
  S.authMode = 'unauthenticated';
  S.csrfToken = null;
  S.apiError = 'Signed out. Sign in with your owner token or choose Try Demo Mode.';
  host.render();
}

export function openAuthDialog(S: ArenaHostState, host: ArenaHostApi, message?: string): void {
  const dlg = document.getElementById('authDialog') as HTMLDialogElement | null;
  const statusEl = document.getElementById('authStatusMsg');
  const input = document.getElementById('ownerTokenInput') as HTMLInputElement | null;
  const submitBtn = document.getElementById('authSubmitBtn') as HTMLButtonElement | null;
  const demoBtn = document.getElementById('authDemoBtn') as HTMLButtonElement | null;
  const closeBtn = document.getElementById('authCloseBtn') as HTMLButtonElement | null;
  if (!dlg || !input || !submitBtn) return;

  const setMsg = (m: string) => { if (statusEl) statusEl.textContent = m; };
  setMsg(message || 'Enter your owner token to connect to the live Mirror Spire, or explore sample data in Demo Mode.');
  input.value = '';
  if (closeBtn) closeBtn.onclick = () => dlg.close();
  if (demoBtn) {
    demoBtn.onclick = () => {
      dlg.close();
      void enterDemoMode(S, host);
    };
  }
  submitBtn.onclick = async () => {
    const ownerToken = input.value.trim();
    if (!ownerToken) {
      setMsg('Owner token is required.');
      return;
    }
    submitBtn.disabled = true;
    try {
      const r = await fetch('/api/session', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ownerToken }),
      });
      if (!r.ok) {
        setMsg(r.status === 401 ? 'Invalid owner token.' : `Sign-in failed (${r.status}).`);
        return;
      }
      const data = (await r.json()) as { csrfToken?: string };
      S.csrfToken = typeof data.csrfToken === 'string' ? data.csrfToken : null;
      input.value = '';
      dlg.close();
      const u = new URL(location.href);
      if (u.searchParams.has('demo')) {
        u.searchParams.delete('demo');
        history.replaceState(null, '', u.pathname + u.search + u.hash);
      }
      if (host.reload) await host.reload();
    } catch {
      setMsg('Network error reaching /api/session.');
    } finally {
      submitBtn.disabled = false;
    }
  };
  if (!dlg.open) dlg.showModal();
}

export function applyBootError(
  S: ArenaHostState,
  host: ArenaHostApi,
  status: number,
  auth: boolean,
): void {
  S.demoMode = false;
  S.authMode = auth ? 'unauthenticated' : 'offline';
  S.apiError = auth
    ? 'Sign in with owner token for live Mirror Spire, or try Demo Mode.'
    : status
      ? `Live Worker error (${status}). Retry or try Demo Mode.`
      : 'Live Worker unreachable. Retry or try Demo Mode.';
  host.render();
  if (auth) openAuthDialog(S, host, S.apiError);
}

export function applyWriteError(
  S: ArenaHostState,
  host: ArenaHostApi,
  path: string,
  status: number,
  auth: boolean,
): void {
  if (S.demoMode) return;
  if (auth) {
    S.authMode = 'unauthenticated';
    S.csrfToken = null;
    S.apiError = `Sign in required (${status}) on ${path}`;
  } else {
    S.apiError = status ? `Sync error (${status}) on ${path}` : `Offline write error on ${path}`;
  }
  host.render();
}

export function handleHudKeydown(
  e: KeyboardEvent,
  S: ArenaHostState,
  host: ArenaHostApi,
  cbs: { act: (k: string) => void; openPal: () => void; undo: () => void },
): void {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    cbs.openPal();
    return;
  }
  if (
    e.metaKey ||
    e.ctrlKey ||
    e.altKey ||
    document.querySelector('dialog[open]') ||
    /INPUT|TEXTAREA|SELECT/.test((e.target as HTMLElement | null)?.tagName || '')
  ) {
    return;
  }
  const k = e.key.toLowerCase();
  const maxIdx = Math.max(0, visibleHandCards(S).length - 1);
  if (k >= '1' && k <= '5') { S.sel = Math.min(maxIdx, Number(k) - 1); host.render(); }
  else if (k === 'j' || k === 'k') { S.sel = Math.max(0, Math.min(maxIdx, S.sel + (k === 'j' ? 1 : -1))); host.render(); }
  else if (k === 'z') cbs.undo();
  else {
    const map: Record<string, string> = { e: 'seal', r: 'reply', s: 'chrono', c: 'scroll', f: 'cull', u: 'unsub' };
    if (map[k]) cbs.act(map[k]!);
  }
}
