// SPDX-License-Identifier: Apache-2.0
// Pure runtime-agnostic Mirror Spire v2 Executive Assistant game engine for Assistwen.
// Zero node:* or DOM dependencies so Node, Browser HUD, and Cloudflare Workers share one model.

export type CardIntent = 'vip' | 'calendar' | 'scroll' | 'sweep' | 'draft';

export type TriageAction =
  | 'archive'
  | 'reply'
  | 'schedule'
  | 'attach_scroll'
  | 'full_house'
  | 'unsubscribe'
  | 'defer';

export type PlayMode = 'relaxed_flow' | 'sprint_5min';

export type CharmId =
  | 'vip_beacon'
  | 'chrono_glass'
  | 'scroll_binder'
  | 'dawn_shield'
  | 'sweep_lantern'
  | 'radiant_spire'
  | 'voice_mirror';

export type JokerId = CharmId;

export const MAX_ACTIVE_JOKERS = 3;

export type RankKey =
  | 'dawnlight'
  | 'lantern'
  | 'silverglass'
  | 'starlight'
  | 'suncrest'
  | 'radiant_spire';

export interface RankDef {
  readonly key: RankKey;
  readonly label: string;
  readonly minClarity: number;
}

export const LIGHT_RANKS: readonly RankDef[] = [
  { key: 'dawnlight', label: 'Dawnlight', minClarity: 0 },
  { key: 'lantern', label: 'Lantern', minClarity: 300 },
  { key: 'silverglass', label: 'Silverglass', minClarity: 700 },
  { key: 'starlight', label: 'Starlight', minClarity: 1200 },
  { key: 'suncrest', label: 'Suncrest', minClarity: 1800 },
  { key: 'radiant_spire', label: 'Radiant Spire', minClarity: 2400 },
];

export interface CharmDef {
  readonly id: CharmId;
  readonly name: string;
  readonly bonusLabel: string;
}

export const MIRROR_CHARMS: readonly CharmDef[] = [
  { id: 'vip_beacon', name: 'VIP Beacon', bonusLabel: '+10 Clarity on swift VIP reply' },
  { id: 'chrono_glass', name: 'Chrono Glass', bonusLabel: 'Highlights top 3 focus-safe slots' },
  { id: 'scroll_binder', name: 'Scroll Binder', bonusLabel: 'Ranks recent Drive scrolls first' },
  { id: 'dawn_shield', name: 'Dawn Shield', bonusLabel: 'Absorbs one combo break on recall' },
  { id: 'sweep_lantern', name: 'Sweep Lantern', bonusLabel: '+15 Clarity on verified Tier A/B cull' },
  { id: 'radiant_spire', name: 'Radiant Spire', bonusLabel: '3.0x multiplier on clean 5-card hand' },
  { id: 'voice_mirror', name: 'Voice Mirror', bonusLabel: '+12 Clarity on unedited voice-aligned reply' },
];

const VALID_CHARMS = new Set<string>(MIRROR_CHARMS.map((c) => c.id));
const VALID_INTENTS = new Set<string>(['vip', 'calendar', 'scroll', 'sweep', 'draft']);
const VALID_RECALL_KINDS = new Set<string>(['reply', 'calendar', 'unsubscribe', 'scroll']);
const VALID_RECALL_STATUS = new Set<string>(['pending_recall', 'recalled', 'released']);

export interface StormBossDef {
  readonly id: string;
  readonly wave: number;
  readonly name: string;
  readonly focus: string;
  readonly targetClears: number;
  readonly bonusClarity: number;
}

export const STORM_BOSS_WAVES: readonly StormBossDef[] = [
  { id: 'newsletter_squall', wave: 1, name: 'Newsletter Squall', focus: 'Cull repeating lists safely', targetClears: 5, bonusClarity: 80 },
  { id: 'calendar_tempest', wave: 2, name: 'Calendar Tempest', focus: 'Confirm 3-chip slots within 70% cap', targetClears: 5, bonusClarity: 100 },
  { id: 'attachment_fog', wave: 3, name: 'Attachment Fog', focus: 'Attach verified Drive scrolls safely', targetClears: 5, bonusClarity: 120 },
  { id: 'vip_gale', wave: 4, name: 'VIP Gale', focus: 'Answer high-priority personal threads', targetClears: 5, bonusClarity: 150 },
  { id: 'inbox_eclipse', wave: 5, name: 'Inbox Eclipse', focus: 'Reach Quiet Spire with full hand synergy', targetClears: 5, bonusClarity: 200 },
];

export const COMBO_MULTIPLIERS: Readonly<Record<string, { label: string; mult: number; baseClarity: number }>> = {
  clean_clear: { label: 'Clean Clear', mult: 1.0, baseClarity: 15 },
  swift_reply: { label: 'Swift Reply', mult: 1.5, baseClarity: 30 },
  time_turner: { label: 'Time-Turner', mult: 2.0, baseClarity: 40 },
  radiant_full_house: { label: 'Radiant Full House', mult: 3.0, baseClarity: 60 },
};

export const INTENT_BASE_CLARITY: Readonly<Record<CardIntent, number>> = {
  vip: 30,
  calendar: 25,
  scroll: 20,
  sweep: 40,
  draft: 15,
};

export const DECK_CULL_CLARITY = 50;
export const ENDOWED_PROGRESS_FLOOR = 0.2;
export const RECALL_WINDOW_MS = 10_000;
export const SPRINT_DURATION_MS = 300_000;

export interface HandCard {
  readonly id: string;
  readonly intent: CardIntent;
  readonly title: string;
  readonly fromAddr: string;
  readonly minutesSaved?: number;
}

export interface RecallDelta {
  readonly clarityDelta: number;
  readonly clearedDelta: number;
  readonly repliedDelta: number;
  readonly scheduledDelta: number;
  readonly scrollsDelta: number;
  readonly cullsDelta: number;
  readonly minutesDelta: number;
}

export interface RecallTicket {
  readonly id: string;
  readonly kind: 'reply' | 'calendar' | 'unsubscribe' | 'scroll';
  readonly summary: string;
  readonly createdAtMs: number;
  readonly releaseAtMs: number;
  readonly status: 'pending_recall' | 'recalled' | 'released';
  readonly reversal?: RecallDelta;
}

export interface QuietSpireReport {
  readonly clearedCount: number;
  readonly repliedCount: number;
  readonly scheduledCount: number;
  readonly scrollsAttached: number;
  readonly cullsCount: number;
  readonly minutesReclaimed: number;
  readonly clarityXp: number;
  readonly rank: RankDef;
  readonly quietSpireReached: boolean;
}

export interface SpireState {
  readonly schemaVersion: 1;
  readonly mode: PlayMode;
  readonly clarityXp: number;
  readonly streakDays: number;
  readonly cleanChain: number;
  readonly handClears: number;
  readonly accuracyShield: number;
  readonly maxShield: number;
  readonly charms: CharmId[];
  readonly activeJokers: CharmId[];
  readonly restDays: string[];
  readonly styleAttunementPct: number;
  readonly cullsCount: number;
  readonly bossWaveIndex: number;
  readonly bossProgress: number;
  readonly clearedCount: number;
  readonly repliedCount: number;
  readonly scheduledCount: number;
  readonly scrollsAttached: number;
  readonly minutesReclaimed: number;
  readonly hand: HandCard[];
  readonly recalls: RecallTicket[];
  readonly updatedAt: string;
}

export interface DispatchOutcome {
  readonly state: SpireState;
  readonly comboName: string;
  readonly comboMultiplier: number;
  readonly clarityDelta: number;
  readonly rankPromotedTo: RankKey | null;
  readonly unlockedCharms: CharmId[];
  readonly bossDefeated: string | null;
}

/** Creates a fresh Mirror Spire v2 profile with one starting Accuracy Shield. */
export function createInitialSpireState(
  nowIso = '2026-12-10T00:00:00Z',
  mode: PlayMode = 'relaxed_flow',
): SpireState {
  return {
    schemaVersion: 1,
    mode,
    clarityXp: 0,
    streakDays: 1,
    cleanChain: 0,
    handClears: 0,
    accuracyShield: 1,
    maxShield: 2,
    charms: ['dawn_shield'],
    activeJokers: ['dawn_shield'],
    restDays: [],
    styleAttunementPct: 80,
    cullsCount: 0,
    bossWaveIndex: 0,
    bossProgress: 0,
    clearedCount: 0,
    repliedCount: 0,
    scheduledCount: 0,
    scrollsAttached: 0,
    minutesReclaimed: 0,
    hand: [],
    recalls: [],
    updatedAt: nowIso,
  };
}

/** Resolves the Light Rank for a given Clarity XP total. */
export function rankForClarity(clarityXp: number): RankDef {
  let current = LIGHT_RANKS[0]!;
  for (const rank of LIGHT_RANKS) {
    if (clarityXp >= rank.minClarity) current = rank;
  }
  return current;
}

/**
 * Returns endowed rank progress in [0.20, 1.0] for the visual meter so players
 * never stare at an empty bar at Dawnlight 0 XP.
 */
export function rankProgressFraction(clarityXp: number): number {
  const rank = rankForClarity(clarityXp);
  const idx = LIGHT_RANKS.findIndex((r) => r.key === rank.key);
  const next = LIGHT_RANKS[idx + 1];
  if (!next) return 1.0;
  const span = Math.max(1, next.minClarity - rank.minClarity);
  const raw = Math.min(1, Math.max(0, (clarityXp - rank.minClarity) / span));
  return Number((ENDOWED_PROGRESS_FLOOR + (1 - ENDOWED_PROGRESS_FLOOR) * raw).toFixed(4));
}

/** Deals up to 5 priority cards as the current Intent Hand. */
export function dealIntentHand(state: SpireState, candidates: readonly HandCard[], nowIso: string): SpireState {
  const priority: Readonly<Record<CardIntent, number>> = {
    vip: 0,
    calendar: 1,
    scroll: 2,
    draft: 3,
    sweep: 4,
  };
  const hand = [...candidates]
    .sort((a, b) => priority[a.intent] - priority[b.intent])
    .slice(0, 5);
  return { ...state, hand, handClears: 0, updatedAt: nowIso };
}

function waveMatchesAction(
  waveIndex: number,
  action: TriageAction,
  card: HandCard,
  verifiedCull: boolean,
): boolean {
  switch (waveIndex) {
    case 0:
      return (action === 'unsubscribe' && verifiedCull) || (action === 'archive' && card.intent === 'sweep');
    case 1:
      return action === 'schedule' || action === 'full_house';
    case 2:
      return action === 'attach_scroll' || action === 'full_house';
    case 3:
      return (action === 'reply' && card.intent === 'vip') || action === 'full_house';
    case 4:
      return action !== 'defer';
    default:
      return false;
  }
}

/**
 * Equips up to 3 Workflow Jokers into active slots with free swapping (SDT autonomy).
 */
export function equipJokers(
  state: SpireState,
  jokers: readonly CharmId[],
  nowIso?: string,
): SpireState {
  const unique: CharmId[] = [];
  for (const id of jokers) {
    if (!VALID_CHARMS.has(id)) {
      throw new Error(`Invalid workflow joker id: ${id}`);
    }
    if (!unique.includes(id)) {
      unique.push(id);
    }
    if (unique.length >= MAX_ACTIVE_JOKERS) break;
  }
  return {
    ...state,
    activeJokers: unique,
    updatedAt: nowIso ?? state.updatedAt,
  };
}

/**
 * Computes inbox Deck Purity percentage (0..100), rising as Deck Thinning / RFC 8058
 * unsubscribes shrink non-human volume relative to human correspondence.
 */
export function computeDeckPurity(humanCount: number, totalCount: number): number {
  if (!Number.isFinite(totalCount) || totalCount <= 0) return 100;
  const safeHuman = Number.isFinite(humanCount) ? Math.max(0, Math.min(totalCount, humanCount)) : 0;
  return Math.round((safeHuman / totalCount) * 100);
}

/**
 * Updates Voice Mirror style attunement percentage (0..100) after a draft review.
 */
export function recordStyleAttunement(prevPct: number, acceptedUnedited: boolean): number {
  const base = Number.isFinite(prevPct) ? Math.max(0, Math.min(100, Math.round(prevPct))) : 80;
  const target = acceptedUnedited ? 100 : 0;
  const ema = Math.round(base * 0.85 + target * 0.15);
  if (acceptedUnedited) {
    return base >= 100 ? 100 : Math.min(100, Math.max(base + 1, ema));
  }
  return base <= 0 ? 0 : Math.max(0, Math.min(base - 1, ema));
}

/**
 * Toggles a Sabbath / Rest Day ISO date (`YYYY-MM-DD`) while preserving streakDays intact.
 */
export function toggleRestDay(state: SpireState, isoDate: string, nowIso?: string): SpireState {
  const day = isoDate.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    throw new Error(`Invalid ISO rest day date: ${isoDate}`);
  }
  const exists = state.restDays.includes(day);
  const restDays = exists
    ? state.restDays.filter((d) => d !== day)
    : [...state.restDays, day].sort();
  return {
    ...state,
    restDays,
    streakDays: state.streakDays,
    updatedAt: nowIso ?? state.updatedAt,
  };
}

/** Applies one player triage/reply/calendar/scroll/cull action and returns updated Spire state + rewards. */
export function applyTriageAction(
  state: SpireState,
  cardId: string,
  action: TriageAction,
  options: { nowIso: string; verifiedCull?: boolean; uneditedReply?: boolean } = { nowIso: '2026-12-10T00:00:00Z' },
): DispatchOutcome {
  const card = state.hand.find((c) => c.id === cardId);
  if (!card) {
    return {
      state,
      comboName: 'No-Op',
      comboMultiplier: 0,
      clarityDelta: 0,
      rankPromotedTo: null,
      unlockedCharms: [],
      bossDefeated: null,
    };
  }

  const nextHand = state.hand.filter((c) => c.id !== cardId);
  if (action === 'defer') {
    return {
      state: { ...state, hand: nextHand, updatedAt: options.nowIso },
      comboName: 'Deferred',
      comboMultiplier: 0,
      clarityDelta: 0,
      rankPromotedTo: null,
      unlockedCharms: [],
      bossDefeated: null,
    };
  }

  const prevRank = rankForClarity(state.clarityXp).key;
  const fullHouseQualified = action === 'full_house' && state.handClears === 4 && nextHand.length === 0;
  let comboKey: keyof typeof COMBO_MULTIPLIERS;
  if (fullHouseQualified) {
    comboKey = 'radiant_full_house';
  } else if (action === 'full_house' || action === 'reply') {
    comboKey = 'swift_reply';
  } else if (action === 'schedule') {
    comboKey = 'time_turner';
  } else {
    comboKey = 'clean_clear';
  }

  const combo = COMBO_MULTIPLIERS[comboKey]!;
  const verifiedCull = options.verifiedCull !== false;
  const unverifiedCull = action === 'unsubscribe' && !verifiedCull;
  const baseClarity = fullHouseQualified || unverifiedCull
    ? combo.baseClarity
    : INTENT_BASE_CLARITY[card.intent];
  let clarityDelta = Math.round(baseClarity * combo.mult);

  const charms = [...state.charms];
  const unlockedCharms: CharmId[] = [];
  const grantCharm = (id: CharmId) => {
    if (!charms.includes(id)) {
      charms.push(id);
      unlockedCharms.push(id);
    }
  };
  const hasBonus = (id: CharmId): boolean => charms.includes(id) || state.activeJokers.includes(id);

  let cullsCount = state.cullsCount;
  if (action === 'unsubscribe' && verifiedCull) {
    cullsCount += 1;
    clarityDelta += DECK_CULL_CLARITY;
    if (hasBonus('sweep_lantern')) clarityDelta += 15;
    if (cullsCount >= 3) grantCharm('sweep_lantern');
  }

  if ((action === 'reply' || action === 'full_house') && card.intent === 'vip') {
    if (hasBonus('vip_beacon')) clarityDelta += 10;
    grantCharm('vip_beacon');
  }
  if ((action === 'reply' || action === 'full_house') && hasBonus('voice_mirror') && options.uneditedReply === true) {
    clarityDelta += 12;
  }
  if (action === 'schedule' || fullHouseQualified) grantCharm('chrono_glass');
  const attachesScroll = action === 'attach_scroll' || fullHouseQualified || (action === 'full_house' && card.intent === 'scroll');
  if (attachesScroll) grantCharm('scroll_binder');
  if (fullHouseQualified) grantCharm('radiant_spire');

  const cleanChain = state.cleanChain + 1;
  const accuracyShield =
    cleanChain > 0 && cleanChain % 5 === 0 && state.accuracyShield < state.maxShield
      ? state.accuracyShield + 1
      : state.accuracyShield;

  const currentWave = STORM_BOSS_WAVES[state.bossWaveIndex];
  let bossWaveIndex = state.bossWaveIndex;
  let bossProgress = state.bossProgress;
  let bossDefeated: string | null = null;
  if (currentWave && waveMatchesAction(state.bossWaveIndex, action, card, verifiedCull)) {
    bossProgress += 1;
    if (bossProgress >= currentWave.targetClears) {
      clarityDelta += currentWave.bonusClarity;
      bossDefeated = currentWave.name;
      bossProgress = 0;
      bossWaveIndex = state.bossWaveIndex + 1;
    }
  }

  const nextClarity = state.clarityXp + clarityDelta;
  const nextRank = rankForClarity(nextClarity).key;
  if (nextRank === 'radiant_spire') {
    grantCharm('radiant_spire');
  }

  const nextStyleAttunement =
    (action === 'reply' || action === 'full_house') && options.uneditedReply !== undefined
      ? recordStyleAttunement(state.styleAttunementPct, options.uneditedReply)
      : state.styleAttunementPct;

  const nextState: SpireState = {
    ...state,
    clarityXp: nextClarity,
    cleanChain,
    handClears: state.handClears + 1,
    accuracyShield,
    charms,
    styleAttunementPct: nextStyleAttunement,
    cullsCount,
    bossWaveIndex,
    bossProgress,
    clearedCount: state.clearedCount + 1,
    repliedCount: state.repliedCount + (action === 'reply' || action === 'full_house' ? 1 : 0),
    scheduledCount: state.scheduledCount + (action === 'schedule' || fullHouseQualified ? 1 : 0),
    scrollsAttached: state.scrollsAttached + (attachesScroll ? 1 : 0),
    minutesReclaimed: state.minutesReclaimed + (card.minutesSaved ?? 3),
    hand: nextHand,
    updatedAt: options.nowIso,
  };

  return {
    state: nextState,
    comboName: combo.label,
    comboMultiplier: combo.mult,
    clarityDelta,
    rankPromotedTo: nextRank !== prevRank ? nextRank : null,
    unlockedCharms,
    bossDefeated,
  };
}

/** Queues a 10-second pre-release Recall ticket with optional reversible stats delta. */
export function startRecallWindow(
  state: SpireState,
  ticket: { id: string; kind: RecallTicket['kind']; summary: string; reversal?: RecallDelta },
  nowMs: number,
  nowIso: string,
): SpireState {
  const entry: RecallTicket = {
    id: ticket.id,
    kind: ticket.kind,
    summary: ticket.summary,
    createdAtMs: nowMs,
    releaseAtMs: nowMs + RECALL_WINDOW_MS,
    status: 'pending_recall',
    ...(ticket.reversal ? { reversal: ticket.reversal } : {}),
  };
  return {
    ...state,
    recalls: [...state.recalls, entry],
    updatedAt: nowIso,
  };
}

/**
 * Cancels a sealed action within its 10-second Recall countdown and reverts any staged counters.
 * Accuracy Shield absorbs the undo so cleanChain stays intact when a shield is available.
 */
export function recallPendingAction(
  state: SpireState,
  ticketId: string,
  nowMs: number,
  nowIso: string,
): { state: SpireState; recalled: boolean; shieldUsed: boolean } {
  const target = state.recalls.find((r) => r.id === ticketId);
  if (!target || target.status !== 'pending_recall' || nowMs > target.releaseAtMs) {
    return { state, recalled: false, shieldUsed: false };
  }
  const recalls = state.recalls.map((r) =>
    r.id === ticketId ? { ...r, status: 'recalled' as const } : r,
  );
  const shieldUsed = state.accuracyShield > 0;
  const rev = target.reversal;
  return {
    state: {
      ...state,
      clarityXp: Math.max(0, state.clarityXp - (rev?.clarityDelta ?? 0)),
      clearedCount: Math.max(0, state.clearedCount - (rev?.clearedDelta ?? 0)),
      repliedCount: Math.max(0, state.repliedCount - (rev?.repliedDelta ?? 0)),
      scheduledCount: Math.max(0, state.scheduledCount - (rev?.scheduledDelta ?? 0)),
      scrollsAttached: Math.max(0, state.scrollsAttached - (rev?.scrollsDelta ?? 0)),
      cullsCount: Math.max(0, state.cullsCount - (rev?.cullsDelta ?? 0)),
      minutesReclaimed: Math.max(0, state.minutesReclaimed - (rev?.minutesDelta ?? 0)),
      accuracyShield: shieldUsed ? state.accuracyShield - 1 : 0,
      cleanChain: shieldUsed ? state.cleanChain : 0,
      recalls,
      updatedAt: nowIso,
    },
    recalled: true,
    shieldUsed,
  };
}

/** Marks any pending tickets whose 10-second Recall window elapsed as released. */
export function flushElapsedRecalls(state: SpireState, nowMs: number, nowIso: string): SpireState {
  let changed = false;
  const recalls = state.recalls.map((r) => {
    if (r.status === 'pending_recall' && nowMs > r.releaseAtMs) {
      changed = true;
      return { ...r, status: 'released' as const };
    }
    return r;
  });
  return changed ? { ...state, recalls, updatedAt: nowIso } : state;
}

/** Builds the Quiet Spire completion summary when leaving or clearing the hand. */
export function buildQuietSpireReport(state: SpireState, remainingInboxCount: number): QuietSpireReport {
  return {
    clearedCount: state.clearedCount,
    repliedCount: state.repliedCount,
    scheduledCount: state.scheduledCount,
    scrollsAttached: state.scrollsAttached,
    cullsCount: state.cullsCount,
    minutesReclaimed: state.minutesReclaimed,
    clarityXp: state.clarityXp,
    rank: rankForClarity(state.clarityXp),
    quietSpireReached: remainingInboxCount === 0 && state.hand.length === 0,
  };
}

/** Serializes `.assistwen/spire.json` schema v1 deterministically. */
export function serializeSpireState(state: SpireState): string {
  return JSON.stringify(state, null, 2);
}

function readNonNegInt(v: unknown, fallback: number, max = Number.MAX_SAFE_INTEGER): number {
  if (v === undefined) return fallback;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > max) {
    throw new Error('Invalid non-negative integer field in spire.json');
  }
  return v;
}

/** Validates and parses `.assistwen/spire.json` schema v1 strictly. */
export function parseSpireState(raw: string): SpireState {
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed['schemaVersion'] !== 1) {
    throw new Error('Unsupported or invalid Mirror Spire schema version');
  }
  const mode = parsed['mode'];
  if (mode !== 'relaxed_flow' && mode !== 'sprint_5min') {
    throw new Error('Invalid play mode in spire.json');
  }
  const clarityXp = readNonNegInt(parsed['clarityXp'], -1);
  if (clarityXp < 0) throw new Error('Invalid clarityXp in spire.json');

  const rawCharms = parsed['charms'];
  if (rawCharms !== undefined && !Array.isArray(rawCharms)) throw new Error('Invalid charms list');
  const charms = (rawCharms ?? []).map((c) => {
    if (typeof c !== 'string' || !VALID_CHARMS.has(c)) throw new Error('Invalid charm entry in spire.json');
    return c as CharmId;
  });

  const rawJokers = parsed['activeJokers'];
  if (rawJokers !== undefined && (!Array.isArray(rawJokers) || rawJokers.length > MAX_ACTIVE_JOKERS)) {
    throw new Error('Invalid activeJokers list in spire.json');
  }
  const activeJokers: CharmId[] = rawJokers === undefined
    ? ['dawn_shield']
    : rawJokers.map((j) => {
        if (typeof j !== 'string' || !VALID_CHARMS.has(j)) throw new Error('Invalid activeJokers entry in spire.json');
        return j as CharmId;
      });

  const rawRestDays = parsed['restDays'];
  if (rawRestDays !== undefined && !Array.isArray(rawRestDays)) {
    throw new Error('Invalid restDays list in spire.json');
  }
  const restDays: string[] = (rawRestDays ?? []).map((d) => {
    if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d)) {
      throw new Error('Invalid restDays entry in spire.json');
    }
    return d;
  });

  const rawHand = parsed['hand'];
  if (rawHand !== undefined && !Array.isArray(rawHand)) throw new Error('Invalid hand array');
  const hand: HandCard[] = (rawHand ?? []).map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Invalid card in spire.json');
    const c = item as Record<string, unknown>;
    if (
      typeof c['id'] !== 'string' ||
      typeof c['intent'] !== 'string' ||
      !VALID_INTENTS.has(c['intent']) ||
      typeof c['title'] !== 'string' ||
      typeof c['fromAddr'] !== 'string'
    ) {
      throw new Error('Malformed card entry in spire.json');
    }
    return {
      id: c['id'],
      intent: c['intent'] as CardIntent,
      title: c['title'],
      fromAddr: c['fromAddr'],
      ...(typeof c['minutesSaved'] === 'number' && Number.isFinite(c['minutesSaved']) && c['minutesSaved'] >= 0
        ? { minutesSaved: c['minutesSaved'] }
        : {}),
    };
  });

  const rawRecalls = parsed['recalls'];
  if (rawRecalls !== undefined && !Array.isArray(rawRecalls)) throw new Error('Invalid recalls array');
  const recalls: RecallTicket[] = (rawRecalls ?? []).map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Invalid recall ticket in spire.json');
    const r = item as Record<string, unknown>;
    if (
      typeof r['id'] !== 'string' ||
      typeof r['kind'] !== 'string' ||
      !VALID_RECALL_KINDS.has(r['kind']) ||
      typeof r['summary'] !== 'string' ||
      typeof r['createdAtMs'] !== 'number' ||
      !Number.isFinite(r['createdAtMs']) ||
      typeof r['releaseAtMs'] !== 'number' ||
      !Number.isFinite(r['releaseAtMs']) ||
      typeof r['status'] !== 'string' ||
      !VALID_RECALL_STATUS.has(r['status'])
    ) {
      throw new Error('Malformed recall entry in spire.json');
    }
    let reversal: RecallDelta | undefined;
    if (r['reversal'] !== undefined) {
      if (!r['reversal'] || typeof r['reversal'] !== 'object' || Array.isArray(r['reversal'])) {
        throw new Error('Malformed reversal entry in spire.json');
      }
      const rev = r['reversal'] as Record<string, unknown>;
      reversal = {
        clarityDelta: readNonNegInt(rev['clarityDelta'], 0),
        clearedDelta: readNonNegInt(rev['clearedDelta'], 0),
        repliedDelta: readNonNegInt(rev['repliedDelta'], 0),
        scheduledDelta: readNonNegInt(rev['scheduledDelta'], 0),
        scrollsDelta: readNonNegInt(rev['scrollsDelta'], 0),
        cullsDelta: readNonNegInt(rev['cullsDelta'], 0),
        minutesDelta: readNonNegInt(rev['minutesDelta'], 0),
      };
    }
    const ticket: RecallTicket = {
      id: r['id'],
      kind: r['kind'] as RecallTicket['kind'],
      summary: r['summary'],
      createdAtMs: r['createdAtMs'],
      releaseAtMs: r['releaseAtMs'],
      status: r['status'] as RecallTicket['status'],
      ...(reversal ? { reversal } : {}),
    };
    return ticket;
  });

  return {
    schemaVersion: 1,
    mode,
    clarityXp,
    streakDays: readNonNegInt(parsed['streakDays'], 1),
    cleanChain: readNonNegInt(parsed['cleanChain'], 0),
    handClears: readNonNegInt(parsed['handClears'], 0, 5),
    accuracyShield: readNonNegInt(parsed['accuracyShield'], 0, 10),
    maxShield: readNonNegInt(parsed['maxShield'], 2, 10),
    charms,
    activeJokers,
    restDays,
    styleAttunementPct: readNonNegInt(parsed['styleAttunementPct'], 80, 100),
    cullsCount: readNonNegInt(parsed['cullsCount'], 0),
    bossWaveIndex: readNonNegInt(parsed['bossWaveIndex'], 0, STORM_BOSS_WAVES.length),
    bossProgress: readNonNegInt(parsed['bossProgress'], 0, 10),
    clearedCount: readNonNegInt(parsed['clearedCount'], 0),
    repliedCount: readNonNegInt(parsed['repliedCount'], 0),
    scheduledCount: readNonNegInt(parsed['scheduledCount'], 0),
    scrollsAttached: readNonNegInt(parsed['scrollsAttached'], 0),
    minutesReclaimed: readNonNegInt(parsed['minutesReclaimed'], 0),
    hand,
    recalls,
    updatedAt: typeof parsed['updatedAt'] === 'string' ? parsed['updatedAt'] : '2026-12-10T00:00:00Z',
  };
}
