import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LIGHT_RANKS,
  STORM_BOSS_WAVES,
  applyTriageAction,
  buildQuietSpireReport,
  createInitialSpireState,
  dealIntentHand,
  flushElapsedRecalls,
  parseSpireState,
  rankForClarity,
  rankProgressFraction,
  recallPendingAction,
  serializeSpireState,
  startRecallWindow,
} from '../src/game/mailadriel-model.ts';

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

test('Balatro combos, Deck Culls, Charms, and Storm Boss waves award expected Clarity', () => {
  let state = dealIntentHand(
    createInitialSpireState('2026-12-10T10:00:00Z', 'sprint_5min'),
    [
      { id: 'v1', intent: 'vip', title: 'VIP Reply', fromAddr: 'vip@example.com', minutesSaved: 6 },
      { id: 'cal1', intent: 'calendar', title: 'Time-Turner', fromAddr: 'team@example.com' },
      { id: 's1', intent: 'sweep', title: 'Noise 1', fromAddr: 'n1@example.org' },
      { id: 's2', intent: 'sweep', title: 'Noise 2', fromAddr: 'n2@example.org' },
      { id: 's3', intent: 'sweep', title: 'Noise 3', fromAddr: 'n3@example.org' },
    ],
    '2026-12-10T10:00:00Z',
  );

  const r1 = applyTriageAction(state, 'v1', 'reply', { nowIso: '2026-12-10T10:00:10Z' });
  assert.equal(r1.comboName, 'Swift Reply');
  assert.equal(r1.comboMultiplier, 1.5);
  assert.equal(r1.unlockedCharm, 'vip_beacon');
  assert.equal(r1.clarityDelta, 45);
  state = r1.state;

  const r2 = applyTriageAction(state, 'cal1', 'schedule', { nowIso: '2026-12-10T10:00:20Z' });
  assert.equal(r2.comboName, 'Time-Turner');
  assert.equal(r2.comboMultiplier, 2.0);
  assert.equal(r2.clarityDelta, 80);
  state = r2.state;

  const r3 = applyTriageAction(state, 's1', 'unsubscribe', { nowIso: '2026-12-10T10:00:30Z', verifiedCull: true });
  state = r3.state;
  const r4 = applyTriageAction(state, 's2', 'unsubscribe', { nowIso: '2026-12-10T10:00:40Z', verifiedCull: true });
  state = r4.state;
  const r5 = applyTriageAction(state, 's3', 'unsubscribe', { nowIso: '2026-12-10T10:00:50Z', verifiedCull: true });
  state = r5.state;

  assert.equal(r5.unlockedCharm, 'sweep_lantern');
  assert.equal(r5.bossDefeated, STORM_BOSS_WAVES[0]!.name);
  assert.equal(state.cullsCount, 3);
  assert.equal(r5.rankPromotedTo ?? rankForClarity(state.clarityXp).key, 'lantern');

  const quiet = buildQuietSpireReport(state, 0);
  assert.equal(quiet.quietSpireReached, true);
  assert.equal(quiet.clearedCount, 5);
  assert.equal(quiet.minutesReclaimed, 18);
});

test('10-second Undo Recall cancels safely and Accuracy Shield preserves cleanChain', () => {
  let state = applyTriageAction(
    dealIntentHand(
      createInitialSpireState('2026-12-10T10:00:00Z'),
      [{ id: 'fh1', intent: 'scroll', title: 'Proposal + Slot + Scroll', fromAddr: 'c@example.com' }],
      '2026-12-10T10:00:00Z',
    ),
    'fh1',
    'full_house',
    { nowIso: '2026-12-10T10:00:05Z' },
  ).state;

  assert.equal(state.cleanChain, 1);
  assert.equal(state.accuracyShield, 1);

  state = startRecallWindow(
    state,
    { id: 't-1', kind: 'reply', summary: 'Send proposal with Q4 deck' },
    1_000_000,
    '2026-12-10T10:00:10Z',
  );
  const undo = recallPendingAction(state, 't-1', 1_005_000, '2026-12-10T10:00:15Z');
  assert.equal(undo.recalled, true);
  assert.equal(undo.shieldUsed, true);
  assert.equal(undo.state.accuracyShield, 0);
  assert.equal(undo.state.cleanChain, 1);

  // Elapsed window cannot be recalled after 10s
  let s2 = startRecallWindow(
    undo.state,
    { id: 't-2', kind: 'calendar', summary: 'Confirm Friday 2pm' },
    2_000_000,
    '2026-12-10T10:01:00Z',
  );
  const lateUndo = recallPendingAction(s2, 't-2', 2_010_500, '2026-12-10T10:01:11Z');
  assert.equal(lateUndo.recalled, false);
  s2 = flushElapsedRecalls(s2, 2_010_500, '2026-12-10T10:01:11Z');
  assert.equal(s2.recalls[1]?.status, 'released');
});

test('spire.json schema v1 round-trips cleanly and rejects invalid versions', () => {
  const s = createInitialSpireState('2026-12-10T12:00:00Z', 'relaxed_flow');
  const raw = serializeSpireState(s);
  const parsed = parseSpireState(raw);
  assert.deepEqual(parsed, s);
  assert.throws(() => parseSpireState('{"schemaVersion":99,"clarityXp":0,"mode":"relaxed_flow"}'));
});
