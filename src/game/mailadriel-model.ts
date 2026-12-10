// SPDX-License-Identifier: Apache-2.0
// Pure runtime-agnostic Mirror Spire v2 game engine for Mailadriel.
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
  | 'radiant_spire';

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
];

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

export interface RecallTicket {
  readonly id: string;
  readonly kind: 'reply' | 'calendar' | 'unsubscribe' | 'scroll';
  readonly summary: string;
  readonly createdAtMs: number;
  readonly releaseAtMs: number;
  readonly status: 'pending_recall' | 'recalled' | 'released';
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
  readonly accuracyShield: number;
  readonly maxShield: number;
  readonly charms: CharmId[];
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
  readonly unlockedCharm: CharmId | null;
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
    accuracyShield: 1,
    maxShield: 2,
    charms: ['dawn_shield'],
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
  return { ...state, hand, updatedAt: nowIso };
}

function comboKeyForAction(action: TriageAction): keyof typeof COMBO_MULTIPLIERS {
  switch (action) {
    case 'reply':
      return 'swift_reply';
    case 'schedule':
      return 'time_turner';
    case 'full_house':
      return 'radiant_full_house';
    default:
      return 'clean_clear';
  }
}

/** Applies one player triage/reply/calendar/scroll/cull action and returns updated Spire state + rewards. */
export function applyTriageAction(
  state: SpireState,
  cardId: string,
  action: TriageAction,
  options: { nowIso: string; verifiedCull?: boolean } = { nowIso: '2026-12-10T00:00:00Z' },
): DispatchOutcome {
  const card = state.hand.find((c) => c.id === cardId);
  const nextHand = state.hand.filter((c) => c.id !== cardId);
  const prevRank = rankForClarity(state.clarityXp).key;

  let comboKey = comboKeyForAction(action);
  const combo = COMBO_MULTIPLIERS[comboKey]!;
  let clarityDelta = Math.round(combo.baseClarity * combo.mult);

  const charms = [...state.charms];
  let unlockedCharm: CharmId | null = null;
  const grantCharm = (id: CharmId) => {
    if (!charms.includes(id)) {
      charms.push(id);
      unlockedCharm = id;
    }
  };

  let cullsCount = state.cullsCount;
  if (action === 'unsubscribe' && options.verifiedCull !== false) {
    cullsCount += 1;
    clarityDelta += DECK_CULL_CLARITY;
    if (charms.includes('sweep_lantern')) clarityDelta += 15;
    if (cullsCount >= 3) grantCharm('sweep_lantern');
  }

  if (action === 'reply' && card?.intent === 'vip') {
    if (charms.includes('vip_beacon')) clarityDelta += 10;
    grantCharm('vip_beacon');
  }
  if (action === 'schedule') grantCharm('chrono_glass');
  if (action === 'attach_scroll' || action === 'full_house') grantCharm('scroll_binder');
  if (action === 'full_house') grantCharm('radiant_spire');

  const cleanChain = action === 'defer' ? state.cleanChain : state.cleanChain + 1;
  const accuracyShield =
    cleanChain > 0 && cleanChain % 5 === 0 && state.accuracyShield < state.maxShield
      ? state.accuracyShield + 1
      : state.accuracyShield;

  const currentWave = STORM_BOSS_WAVES[state.bossWaveIndex];
  let bossWaveIndex = state.bossWaveIndex;
  let bossProgress = action === 'defer' ? state.bossProgress : state.bossProgress + 1;
  let bossDefeated: string | null = null;
  if (currentWave && bossProgress >= currentWave.targetClears) {
    clarityDelta += currentWave.bonusClarity;
    bossDefeated = currentWave.name;
    bossProgress = 0;
    bossWaveIndex = Math.min(STORM_BOSS_WAVES.length - 1, state.bossWaveIndex + 1);
  }

  const nextClarity = state.clarityXp + clarityDelta;
  const nextRank = rankForClarity(nextClarity).key;
  if (nextRank === 'silverglass' || nextRank === 'radiant_spire') {
    grantCharm('radiant_spire');
  }

  const nextState: SpireState = {
    ...state,
    clarityXp: nextClarity,
    cleanChain,
    accuracyShield,
    charms,
    cullsCount,
    bossWaveIndex,
    bossProgress,
    clearedCount: state.clearedCount + (action === 'defer' ? 0 : 1),
    repliedCount: state.repliedCount + (action === 'reply' || action === 'full_house' ? 1 : 0),
    scheduledCount: state.scheduledCount + (action === 'schedule' || action === 'full_house' ? 1 : 0),
    scrollsAttached: state.scrollsAttached + (action === 'attach_scroll' || action === 'full_house' ? 1 : 0),
    minutesReclaimed: state.minutesReclaimed + (card?.minutesSaved ?? (action === 'defer' ? 0 : 3)),
    hand: nextHand,
    updatedAt: options.nowIso,
  };

  return {
    state: nextState,
    comboName: combo.label,
    comboMultiplier: combo.mult,
    clarityDelta,
    rankPromotedTo: nextRank !== prevRank ? nextRank : null,
    unlockedCharm,
    bossDefeated,
  };
}

/** Queues a 10-second pre-release Recall ticket after the owner approves in Wax Seal. */
export function startRecallWindow(
  state: SpireState,
  ticket: { id: string; kind: RecallTicket['kind']; summary: string },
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
  };
  return {
    ...state,
    recalls: [...state.recalls, entry],
    updatedAt: nowIso,
  };
}

/**
 * Cancels a sealed action within its 10-second Recall countdown.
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
  return {
    state: {
      ...state,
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

/** Serializes `.mailadriel/spire.json` schema v1 deterministically. */
export function serializeSpireState(state: SpireState): string {
  return JSON.stringify(state, null, 2);
}

/** Validates and parses `.mailadriel/spire.json` schema v1 without trusting arbitrary input. */
export function parseSpireState(raw: string): SpireState {
  const parsed = JSON.parse(raw) as Partial<SpireState>;
  if (!parsed || typeof parsed !== 'object' || parsed.schemaVersion !== 1) {
    throw new Error('Unsupported or invalid Mirror Spire schema version');
  }
  if (typeof parsed.clarityXp !== 'number' || !Number.isFinite(parsed.clarityXp) || parsed.clarityXp < 0) {
    throw new Error('Invalid clarityXp in spire.json');
  }
  if (parsed.mode !== 'relaxed_flow' && parsed.mode !== 'sprint_5min') {
    throw new Error('Invalid play mode in spire.json');
  }
  return {
    schemaVersion: 1,
    mode: parsed.mode,
    clarityXp: parsed.clarityXp,
    streakDays: typeof parsed.streakDays === 'number' ? parsed.streakDays : 1,
    cleanChain: typeof parsed.cleanChain === 'number' ? parsed.cleanChain : 0,
    accuracyShield: typeof parsed.accuracyShield === 'number' ? parsed.accuracyShield : 0,
    maxShield: typeof parsed.maxShield === 'number' ? parsed.maxShield : 2,
    charms: Array.isArray(parsed.charms) ? (parsed.charms as CharmId[]) : [],
    cullsCount: typeof parsed.cullsCount === 'number' ? parsed.cullsCount : 0,
    bossWaveIndex: typeof parsed.bossWaveIndex === 'number' ? parsed.bossWaveIndex : 0,
    bossProgress: typeof parsed.bossProgress === 'number' ? parsed.bossProgress : 0,
    clearedCount: typeof parsed.clearedCount === 'number' ? parsed.clearedCount : 0,
    repliedCount: typeof parsed.repliedCount === 'number' ? parsed.repliedCount : 0,
    scheduledCount: typeof parsed.scheduledCount === 'number' ? parsed.scheduledCount : 0,
    scrollsAttached: typeof parsed.scrollsAttached === 'number' ? parsed.scrollsAttached : 0,
    minutesReclaimed: typeof parsed.minutesReclaimed === 'number' ? parsed.minutesReclaimed : 0,
    hand: Array.isArray(parsed.hand) ? (parsed.hand as HandCard[]) : [],
    recalls: Array.isArray(parsed.recalls) ? (parsed.recalls as RecallTicket[]) : [],
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '2026-12-10T00:00:00Z',
  };
}
