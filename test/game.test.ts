import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  INTENT_BASE_CLARITY,
  LIGHT_RANKS,
  MAX_ACTIVE_JOKERS,
  MIRROR_CHARMS,
  STORM_BOSS_WAVES,
  applyTriageAction,
  buildQuietSpireReport,
  computeDeckPurity,
  createInitialSpireState,
  dealIntentHand,
  equipJokers,
  flushElapsedRecalls,
  parseSpireState,
  rankForClarity,
  rankProgressFraction,
  recallPendingAction,
  recordStyleAttunement,
  serializeSpireState,
  startRecallWindow,
  toggleRestDay,
} from '../src/game/assistwen-model.ts';

test('rank progression starts with 20% endowed Dawnlight progress and promotes cleanly', () => {
  assert.equal(LIGHT_RANKS.length, 6);
  assert.equal(rankForClarity(0).key, 'dawnlight');
  assert.equal(rankProgressFraction(0), 0.2);
  assert.equal(rankForClarity(300).key, 'lantern');
  assert.equal(rankForClarity(2400).key, 'radiant_spire');
  assert.equal(rankProgressFraction(2400), 1.0);
});

test('dealIntentHand prioritizes vip -> calendar -> scroll -> draft -> sweep capped at 5 cards', () => {
  const s0 = createInitialSpireState('2026-12-10T10:00:00Z');
  const dealt = dealIntentHand(
    s0,
    [
      { id: 'c1', intent: 'sweep', title: 'Digest', fromAddr: 'news@example.org' },
      { id: 'c2', intent: 'vip', title: 'Contract Sign-off', fromAddr: 'ceo@example.com' },
      { id: 'c3', intent: 'scroll', title: 'Attach Deck', fromAddr: 'pm@example.com' },
      { id: 'c4', intent: 'calendar', title: 'Board Sync', fromAddr: 'ops@example.com' },
      { id: 'c5', intent: 'draft', title: 'Follow-up', fromAddr: 'sales@example.com' },
      { id: 'c6', intent: 'sweep', title: 'Extra Promo', fromAddr: 'promo@example.net' },
    ],
    '2026-12-10T10:01:00Z',
  );
  assert.equal(dealt.hand.length, 5);
  assert.deepEqual(
    dealt.hand.map((c) => c.intent),
    ['vip', 'calendar', 'scroll', 'draft', 'sweep'],
  );
});

test('missing cardId is a zero-reward no-op and defer awards zero clarity or minutes', () => {
  const s0 = dealIntentHand(
    createInitialSpireState('2026-12-10T10:00:00Z'),
    [{ id: 'k1', intent: 'draft', title: 'Later', fromAddr: 'peer@example.com', minutesSaved: 7 }],
    '2026-12-10T10:00:00Z',
  );
  const noop = applyTriageAction(s0, 'missing-id', 'reply', { nowIso: '2026-12-10T10:00:05Z' });
  assert.equal(noop.clarityDelta, 0);
  assert.equal(noop.state.hand.length, 1);

  const def = applyTriageAction(s0, 'k1', 'defer', { nowIso: '2026-12-10T10:00:06Z' });
  assert.equal(def.comboName, 'Deferred');
  assert.equal(def.clarityDelta, 0);
  assert.equal(def.state.hand.length, 0);
  assert.equal(def.state.clearedCount, 0);
  assert.equal(def.state.minutesReclaimed, 0);
});

test('full_house requires a clean 5-card hand and awards multiple unlocked charms without overwrite', () => {
  // Single-card hand cannot exploit 3.0x full_house
  const oneCard = dealIntentHand(
    createInitialSpireState('2026-12-10T10:00:00Z'),
    [{ id: 'only', intent: 'scroll', title: 'One', fromAddr: 'a@example.com' }],
    '2026-12-10T10:00:00Z',
  );
  const downgraded = applyTriageAction(oneCard, 'only', 'full_house', { nowIso: '2026-12-10T10:00:01Z' });
  assert.equal(downgraded.comboName, 'Swift Reply');
  assert.equal(downgraded.comboMultiplier, 1.5);
  assert.deepEqual(downgraded.unlockedCharms, ['scroll_binder']);

  // Single non-scroll card downgraded from full_house must NOT grant scroll_binder or scrollsAttached
  const oneDraft = dealIntentHand(
    createInitialSpireState('2026-12-10T10:00:00Z'),
    [{ id: 'draft-only', intent: 'draft', title: 'Text Only', fromAddr: 'a@example.com' }],
    '2026-12-10T10:00:00Z',
  );
  const nonScrollDowngraded = applyTriageAction(oneDraft, 'draft-only', 'full_house', { nowIso: '2026-12-10T10:00:01Z' });
  assert.deepEqual(nonScrollDowngraded.unlockedCharms, []);
  assert.equal(nonScrollDowngraded.state.scrollsAttached, 0);

  // Clean 5-card hand finishing on card 5 earns Radiant Full House 3.0x + radiant_spire charm
  let s = dealIntentHand(
    createInitialSpireState('2026-12-10T10:00:00Z', 'sprint_5min'),
    [
      { id: 'c1', intent: 'vip', title: 'VIP', fromAddr: 'v@example.com' },
      { id: 'c2', intent: 'calendar', title: 'Slot', fromAddr: 'c@example.com' },
      { id: 'c3', intent: 'sweep', title: 'Noise', fromAddr: 'n@example.org' },
      { id: 'c4', intent: 'draft', title: 'Note', fromAddr: 'd@example.com' },
      { id: 'c5', intent: 'scroll', title: 'Deck + Time', fromAddr: 's@example.com' },
    ],
    '2026-12-10T10:00:00Z',
  );
  s = applyTriageAction(s, 'c1', 'reply', { nowIso: '2026-12-10T10:00:01Z' }).state;
  s = applyTriageAction(s, 'c2', 'schedule', { nowIso: '2026-12-10T10:00:02Z' }).state;
  s = applyTriageAction(s, 'c3', 'archive', { nowIso: '2026-12-10T10:00:03Z' }).state;
  s = applyTriageAction(s, 'c4', 'attach_scroll', { nowIso: '2026-12-10T10:00:04Z' }).state;
  const fh = applyTriageAction(s, 'c5', 'full_house', { nowIso: '2026-12-10T10:00:05Z' });
  assert.equal(fh.comboName, 'Radiant Full House');
  assert.equal(fh.comboMultiplier, 3.0);
  assert.equal(fh.clarityDelta, 180);
  assert.ok(fh.unlockedCharms.includes('radiant_spire'));
  assert.equal(buildQuietSpireReport(fh.state, 0).quietSpireReached, true);
});

test('Deck Culls ignore unverified unsubscribes and Storm Boss waves track matching wave objectives up to Wave 5 cap', () => {
  let state = dealIntentHand(
    createInitialSpireState('2026-12-10T10:00:00Z'),
    [
      { id: 'n1', intent: 'sweep', title: 'Sweep 1', fromAddr: 'n1@example.org' },
      { id: 'n2', intent: 'sweep', title: 'Sweep 2', fromAddr: 'n2@example.org' },
      { id: 'n3', intent: 'sweep', title: 'Sweep 3', fromAddr: 'n3@example.org' },
      { id: 'n4', intent: 'sweep', title: 'Sweep 4', fromAddr: 'n4@example.org' },
      { id: 'n5', intent: 'sweep', title: 'Sweep 5', fromAddr: 'n5@example.org' },
    ],
    '2026-12-10T10:00:00Z',
  );
  // Unverified cull grants no DECK_CULL_CLARITY and no boss progress
  state = applyTriageAction(state, 'n1', 'unsubscribe', { nowIso: '2026-12-10T10:00:01Z', verifiedCull: false }).state;
  assert.equal(state.cullsCount, 0);
  assert.equal(state.bossProgress, 0);
  assert.equal(state.clarityXp, 15);

  state = applyTriageAction(state, 'n2', 'unsubscribe', { nowIso: '2026-12-10T10:00:02Z', verifiedCull: true }).state;
  state = applyTriageAction(state, 'n3', 'unsubscribe', { nowIso: '2026-12-10T10:00:03Z', verifiedCull: true }).state;
  state = applyTriageAction(state, 'n4', 'unsubscribe', { nowIso: '2026-12-10T10:00:04Z', verifiedCull: true }).state;
  assert.equal(state.cullsCount, 3);
  assert.ok(state.charms.includes('sweep_lantern'));
  assert.equal(state.bossProgress, 3);

  // Even after completing Wave 5, waveIndex advances past end without re-paying Wave 5 infinitely
  let late = { ...state, bossWaveIndex: STORM_BOSS_WAVES.length - 1, bossProgress: 4 };
  late = dealIntentHand(late, [{ id: 'w5', intent: 'vip', title: 'Final', fromAddr: 'vip@example.com' }], '2026-12-10T10:01:00Z');
  const clearedWave5 = applyTriageAction(late, 'w5', 'reply', { nowIso: '2026-12-10T10:01:01Z' });
  assert.equal(clearedWave5.bossDefeated, STORM_BOSS_WAVES[4]!.name);
  assert.equal(clearedWave5.state.bossWaveIndex, STORM_BOSS_WAVES.length);
  const afterAllWaves = dealIntentHand(
    clearedWave5.state,
    [{ id: 'extra', intent: 'draft', title: 'After', fromAddr: 'a@example.com' }],
    '2026-12-10T10:02:00Z',
  );
  const extraOut = applyTriageAction(afterAllWaves, 'extra', 'archive', { nowIso: '2026-12-10T10:02:01Z' });
  assert.equal(extraOut.bossDefeated, null);
  assert.equal(extraOut.clarityDelta, 15);
});

test('10-second Undo Recall reverts staged rewards and Accuracy Shield absorbs cleanChain reset once', () => {
  let state = dealIntentHand(
    createInitialSpireState('2026-12-10T10:00:00Z'),
    [
      { id: 'm1', intent: 'draft', title: 'Reply 1', fromAddr: 'c@example.com', minutesSaved: 4 },
      { id: 'm2', intent: 'draft', title: 'Reply 2', fromAddr: 'd@example.com', minutesSaved: 4 },
    ],
    '2026-12-10T10:00:00Z',
  );
  const out = applyTriageAction(state, 'm1', 'reply', { nowIso: '2026-12-10T10:00:05Z' });
  state = startRecallWindow(
    out.state,
    {
      id: 't-1',
      kind: 'reply',
      summary: 'Send Reply 1',
      reversal: {
        clarityDelta: out.clarityDelta,
        clearedDelta: 1,
        repliedDelta: 1,
        scheduledDelta: 0,
        scrollsDelta: 0,
        cullsDelta: 0,
        minutesDelta: 4,
      },
    },
    1_000_000,
    '2026-12-10T10:00:10Z',
  );

  // First recall consumes Accuracy Shield, preserves cleanChain, and reverts staged rewards
  const undo1 = recallPendingAction(state, 't-1', 1_005_000, '2026-12-10T10:00:15Z');
  assert.equal(undo1.recalled, true);
  assert.equal(undo1.shieldUsed, true);
  assert.equal(undo1.state.accuracyShield, 0);
  assert.equal(undo1.state.cleanChain, 1);
  assert.equal(undo1.state.clarityXp, 0);
  assert.equal(undo1.state.clearedCount, 0);
  assert.equal(undo1.state.repliedCount, 0);
  assert.equal(undo1.state.minutesReclaimed, 0);

  // Second recall with 0 shields resets cleanChain to 0
  const s2 = startRecallWindow(
    applyTriageAction(undo1.state, 'm2', 'reply', { nowIso: '2026-12-10T10:00:20Z' }).state,
    { id: 't-2', kind: 'reply', summary: 'Send Reply 2' },
    1_020_000,
    '2026-12-10T10:00:21Z',
  );
  const undo2 = recallPendingAction(s2, 't-2', 1_022_000, '2026-12-10T10:00:22Z');
  assert.equal(undo2.recalled, true);
  assert.equal(undo2.shieldUsed, false);
  assert.equal(undo2.state.cleanChain, 0);

  // Elapsed window cannot be recalled after 10s
  const s3 = startRecallWindow(
    undo2.state,
    { id: 't-3', kind: 'calendar', summary: 'Confirm Friday 2pm' },
    2_000_000,
    '2026-12-10T10:01:00Z',
  );
  assert.equal(recallPendingAction(s3, 't-3', 2_010_500, '2026-12-10T10:01:11Z').recalled, false);
  assert.equal(flushElapsedRecalls(s3, 2_010_500, '2026-12-10T10:01:11Z').recalls[2]?.status, 'released');
});

test('spire.json schema v1 validates strictly and round-trips pending recall reversal', () => {
  const withRecall = startRecallWindow(
    createInitialSpireState('2026-12-10T12:00:00Z', 'relaxed_flow'),
    {
      id: 'rt-1',
      kind: 'reply',
      summary: 'Pending recall delta',
      reversal: { clarityDelta: 45, clearedDelta: 1, repliedDelta: 1, scheduledDelta: 0, scrollsDelta: 0, cullsDelta: 0, minutesDelta: 3 },
    },
    5_000,
    '2026-12-10T12:00:05Z',
  );
  const raw = serializeSpireState(withRecall);
  assert.deepEqual(parseSpireState(raw), withRecall);
  assert.throws(() => parseSpireState('{"schemaVersion":99,"clarityXp":0,"mode":"relaxed_flow"}'));
  assert.throws(() => parseSpireState('{"schemaVersion":1,"clarityXp":0,"mode":"relaxed_flow","bossWaveIndex":99}'));
  assert.throws(() => parseSpireState('{"schemaVersion":1,"clarityXp":0,"mode":"relaxed_flow","recalls":[null]}'));
  assert.throws(() => parseSpireState('{"schemaVersion":1,"clarityXp":0,"mode":"relaxed_flow","charms":["fake"]}'));
  assert.throws(() => parseSpireState('{"schemaVersion":1,"clarityXp":0,"mode":"relaxed_flow","activeJokers":["vip_beacon","chrono_glass","scroll_binder","dawn_shield"]}'));

  // Legacy v1 payload without activeJokers / restDays / styleAttunementPct remains parseable
  const legacyParsed = parseSpireState('{"schemaVersion":1,"clarityXp":45,"mode":"relaxed_flow"}');
  assert.deepEqual(legacyParsed.activeJokers, ['dawn_shield']);
  assert.deepEqual(legacyParsed.restDays, []);
  assert.equal(legacyParsed.styleAttunementPct, 80);
});

test('Balatro + SDT upgrades: 3-slot jokers, deck purity, voice attunement, rest days, and intent clarity', () => {
  assert.deepEqual(INTENT_BASE_CLARITY, {
    vip: 30,
    calendar: 25,
    scroll: 20,
    sweep: 40,
    draft: 15,
  });
  assert.ok(MIRROR_CHARMS.some((c) => c.id === 'voice_mirror'));

  let state = createInitialSpireState('2026-12-11T09:00:00Z');
  // Free swap capped at 3 unique slots (SDT autonomy)
  state = equipJokers(
    state,
    ['voice_mirror', 'vip_beacon', 'voice_mirror', 'chrono_glass', 'sweep_lantern'],
    '2026-12-11T09:01:00Z',
  );
  assert.equal(state.activeJokers.length, MAX_ACTIVE_JOKERS);
  assert.deepEqual(state.activeJokers, ['voice_mirror', 'vip_beacon', 'chrono_glass']);
  assert.equal(state.clarityXp, 0);

  // Rest Day preserves streakDays and toggles idempotently
  const rested = toggleRestDay({ ...state, streakDays: 9 }, '2026-12-13T10:00:00Z', '2026-12-13T10:00:00Z');
  assert.equal(rested.streakDays, 9);
  assert.deepEqual(rested.restDays, ['2026-12-13']);
  const unrested = toggleRestDay(rested, '2026-12-13');
  assert.deepEqual(unrested.restDays, []);

  // Deck Purity rises as RFC 8058 unsubscribes thin non-human mail
  const beforeThin = computeDeckPurity(12, 60);
  const afterThin = computeDeckPurity(12, 24);
  assert.ok(afterThin > beforeThin);
  assert.equal(beforeThin, 20);
  assert.equal(afterThin, 50);
  assert.equal(computeDeckPurity(0, 0), 100);

  // Voice attunement moves monotonically on unedited vs edited feedback
  const up = recordStyleAttunement(80, true);
  const down = recordStyleAttunement(80, false);
  assert.ok(up > 80 && up <= 100);
  assert.ok(down < 80 && down >= 0);

  // Intent base clarity + equipped voice_mirror bonus on unedited VIP reply
  state = dealIntentHand(
    state,
    [
      { id: 'v1', intent: 'vip', title: 'Board Reply', fromAddr: 'chair@example.com' },
      { id: 'c1', intent: 'calendar', title: 'Slot Sync', fromAddr: 'ops@example.com' },
      { id: 's1', intent: 'sweep', title: 'Old Digest', fromAddr: 'digest@example.org' },
    ],
    '2026-12-11T09:02:00Z',
  );
  // vip (30 * 1.5 = 45) + vip_beacon (+10) + voice_mirror unedited (+12) = 67
  const vipOut = applyTriageAction(state, 'v1', 'reply', {
    nowIso: '2026-12-11T09:02:10Z',
    uneditedReply: true,
  });
  assert.equal(vipOut.clarityDelta, 67);
  assert.ok(vipOut.state.styleAttunementPct > 80);

  // calendar (25 * 2.0 = 50)
  const calOut = applyTriageAction(vipOut.state, 'c1', 'schedule', { nowIso: '2026-12-11T09:02:20Z' });
  assert.equal(calOut.clarityDelta, 50);

  // sweep archive (40 * 1.0 = 40)
  const sweepOut = applyTriageAction(calOut.state, 's1', 'archive', { nowIso: '2026-12-11T09:02:30Z' });
  assert.equal(sweepOut.clarityDelta, 40);
});
