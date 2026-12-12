import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkDraftVoice, countSentences } from '../src/coaches/voice-gate.ts';

test('checkDraftVoice passes clean 3-sentence reply aligned with initiatives', () => {
  const res = checkDraftVoice(
    {
      subject: 'Re: Q4 Spire Timeline',
      to: ['Partner <partner@example.org>'],
      cc: ['ops@example.com'],
      body: 'Thanks for sending the update. We are prioritizing the Q4 Spire launch this week. Let us confirm Thursday at 2 p.m. for the review.',
    },
    {
      protectedAddresses: ['login-secret@example.net'],
      ownAddresses: ['alias@example.com'],
      initiativesMd: '- Ship Q4 Spire launch\n- Protect Thursday deep focus',
      minAlignmentScore: 0.25,
    },
  );
  assert.equal(res.ok, true);
  assert.deepEqual(res.issues, []);
  assert.equal(res.sentenceCount, 3);
  assert.ok(res.matchedKeywords.includes('spire'));
  assert.ok(res.matchedKeywords.includes('launch'));
  assert.ok(res.initiativeAlignmentScore >= 0.25);
});

test('checkDraftVoice rejects em dashes, spaced en dashes, and sentence budget overflows', () => {
  const withDashes = checkDraftVoice({
    body: 'Sounds good\u2014let us meet. Actually \u2013 maybe Friday.',
  });
  assert.equal(withDashes.ok, false);
  assert.deepEqual(
    withDashes.issues.map((i) => i.code),
    ['em_dash', 'en_dash'],
  );

  const overBudget = checkDraftVoice(
    {
      body: 'One. Two. Three. Four.',
    },
    { maxSentences: 3 },
  );
  assert.equal(overBudget.ok, false);
  assert.equal(overBudget.sentenceCount, 4);
  assert.equal(overBudget.issues[0]?.code, 'sentence_budget');

  const customBudget = checkDraftVoice(
    {
      body: 'One. Two. Three. Four.',
    },
    { maxSentences: 4 },
  );
  assert.equal(customBudget.ok, true);
  assert.equal(countSentences('See https://example.com/a.b for e.g. details. Ready.'), 2);
});

test('checkDraftVoice blocks own/protected recipients, internal leak markers, and low initiative alignment', () => {
  const leaked = checkDraftVoice(
    {
      to: ['"Owner" <protected-login@example.com>'],
      cc: ['public-alias@example.com'],
      body: 'See [image: cid:123] and Reference/notes.md for the draft.',
    },
    {
      protectedAddresses: ['protected-login@example.com'],
      ownAddresses: ['public-alias@example.com'],
      initiativeKeywords: ['roadmap', 'calendar'],
      minAlignmentScore: 0.5,
    },
  );
  assert.equal(leaked.ok, false);
  assert.deepEqual(leaked.leakedRecipients, ['protected-login@example.com', 'public-alias@example.com']);
  assert.deepEqual(
    leaked.issues.map((i) => i.code),
    ['protected_recipient', 'internal_marker', 'initiative_alignment'],
  );
});
