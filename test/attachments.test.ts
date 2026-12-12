import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SCROLL_INLINE_BYTES,
  SCROLL_UPLOAD_MAX_BYTES,
  classifyAttachmentPolicy,
  detectExternalRecipientLeak,
  isIworkScroll,
  rankScrollCandidates,
  type ScrollManifest,
} from '../src/attachments/scrolls.ts';

const sampleScrolls: ScrollManifest[] = [
  {
    fileId: 'g-1',
    provider: 'google',
    name: 'Q4-Budget-Proposal.pdf',
    mimeType: 'application/pdf',
    sizeBytes: 850_000,
    modifiedAt: '2026-12-10T19:00:00Z',
    sharedExternal: false,
  },
  {
    fileId: 'o-2',
    provider: 'onedrive',
    name: 'Company-Holiday-Photos.zip',
    mimeType: 'application/zip',
    sizeBytes: 24_000_000,
    modifiedAt: '2026-12-01T10:00:00Z',
    sharedExternal: false,
  },
  {
    fileId: 'g-3',
    provider: 'google',
    name: 'Product-Demo-4K.mov',
    mimeType: 'video/quicktime',
    sizeBytes: 220_000_000,
    modifiedAt: '2026-12-10T18:00:00Z',
    sharedExternal: true,
  },
];

test('rankScrollCandidates ranks by subject/body keyword relevance and recency with Date.now default', () => {
  const ranked = rankScrollCandidates(sampleScrolls, {
    subject: 'Re: Q4 Budget Proposal review',
    bodyText: 'Can you share the budget proposal PDF?',
    nowIso: '2026-12-10T20:00:00Z',
  });
  assert.equal(ranked[0]?.scroll.fileId, 'g-1');
  assert.ok(ranked[0]!.matchedKeywords.includes('budget'));
  assert.equal(ranked[0]?.policy, 'inline');

  // Default nowMs works when nowIso is omitted
  const withoutNow = rankScrollCandidates(sampleScrolls, {
    subject: 'Product Demo',
    bodyText: '',
  });
  assert.equal(withoutNow[0]?.scroll.fileId, 'g-3');

  assert.equal(classifyAttachmentPolicy(SCROLL_INLINE_BYTES), 'inline');
  assert.equal(classifyAttachmentPolicy(SCROLL_INLINE_BYTES + 1), 'upload_session');
  assert.equal(classifyAttachmentPolicy(SCROLL_UPLOAD_MAX_BYTES + 1), 'share_link');
});

test('detectExternalRecipientLeak handles RFC display-name headers and warns on external domains', () => {
  const internalWithDisplayNames = detectExternalRecipientLeak(
    sampleScrolls[0]!,
    ['"Owner, Primary" <ceo@example.com>', 'Finance Lead <finance@sub.example.com>'],
    'example.com',
  );
  assert.equal(internalWithDisplayNames.isExternalLeak, false);
  assert.equal(internalWithDisplayNames.warning, null);

  const leak = detectExternalRecipientLeak(
    sampleScrolls[0]!,
    ['Owner <ceo@example.com>', 'External Partner <partner@vendor.example.org>'],
    'example.com',
  );
  assert.equal(leak.isExternalLeak, true);
  assert.deepEqual(leak.externalDomains, ['vendor.example.org']);
  assert.deepEqual(leak.externalRecipients, ['partner@vendor.example.org']);
  assert.match(leak.warning ?? '', /External-Recipient Leak Warning/);
});

test('isIworkScroll tags .pages, .numbers, .key and boosts matching document/deck/sheet queries', () => {
  assert.equal(isIworkScroll({ name: 'Board-Memo.pages' }), true);
  assert.equal(isIworkScroll({ name: 'Q4-Model.NUMBERS' }), true);
  assert.equal(isIworkScroll({ name: 'Investor-Overview.key' }), true);
  assert.equal(isIworkScroll({ name: 'Q4-Overview.pdf' }), false);

  const scrolls: ScrollManifest[] = [
    {
      fileId: 'pdf-1',
      provider: 'google',
      name: 'Q4-Overview.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 400_000,
      modifiedAt: '2026-12-10T18:00:00Z',
      sharedExternal: false,
    },
    {
      fileId: 'key-1',
      provider: 'icloud',
      name: 'Q4-Overview.key',
      mimeType: 'application/vnd.apple.keynote',
      sizeBytes: 1_200_000,
      modifiedAt: '2026-12-10T12:00:00Z',
      sharedExternal: false,
    },
    {
      fileId: 'pages-1',
      provider: 'icloud',
      name: 'Launch-Brief.pages',
      mimeType: 'application/vnd.apple.pages',
      sizeBytes: 250_000,
      modifiedAt: '2026-12-10T12:00:00Z',
      sharedExternal: false,
    },
    {
      fileId: 'numbers-1',
      provider: 'icloud',
      name: 'Runway-Model.numbers',
      mimeType: 'application/vnd.apple.numbers',
      sizeBytes: 310_000,
      modifiedAt: '2026-12-10T12:00:00Z',
      sharedExternal: false,
    },
  ];

  const deckQuery = rankScrollCandidates(scrolls, {
    subject: 'Q4 Overview deck',
    bodyText: 'Please share the slide presentation.',
    nowIso: '2026-12-10T20:00:00Z',
  });
  assert.equal(deckQuery[0]?.scroll.fileId, 'key-1');
  assert.equal(deckQuery[0]?.isIwork, true);
  assert.equal(deckQuery[1]?.isIwork, false);

  const sheetQuery = rankScrollCandidates(scrolls, {
    subject: 'Runway spreadsheet',
    bodyText: 'Can you send the latest numbers sheet?',
    nowIso: '2026-12-10T20:00:00Z',
  });
  assert.equal(sheetQuery[0]?.scroll.fileId, 'numbers-1');

  const docQuery = rankScrollCandidates(scrolls, {
    subject: 'Launch document',
    bodyText: 'Looking for the brief doc.',
    nowIso: '2026-12-10T20:00:00Z',
  });
  assert.equal(docQuery[0]?.scroll.fileId, 'pages-1');
});

test('explicit keyword match always outranks newer unrelated iWork files under 5-result limit', () => {
  const candidates: ScrollManifest[] = [
    ...Array.from({ length: 5 }, (_, i) => ({
      fileId: `unrelated-key-${i}`,
      provider: 'icloud' as const,
      name: `Weekly-Update-${i}.key`,
      mimeType: 'application/vnd.apple.keynote',
      sizeBytes: 900_000,
      modifiedAt: '2026-12-10T19:55:00Z',
      sharedExternal: false,
    })),
    {
      fileId: 'atlas-pptx',
      provider: 'onedrive',
      name: 'Atlas.pptx',
      mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      sizeBytes: 1_500_000,
      modifiedAt: '2026-12-05T19:55:00Z',
      sharedExternal: false,
    },
  ];

  const ranked = rankScrollCandidates(
    candidates,
    {
      subject: 'Atlas deck',
      bodyText: 'Please send the Atlas deck.',
      nowIso: '2026-12-10T20:00:00Z',
    },
    5,
  );

  assert.equal(ranked.length, 5);
  assert.equal(ranked[0]?.scroll.fileId, 'atlas-pptx');
  assert.ok(ranked.some((r) => r.scroll.fileId === 'atlas-pptx'));
  assert.ok(ranked[0]!.score > ranked[1]!.score);
});

test('stop words in filenames do not outrank fresh iWork presentation on generic request', () => {
  const candidates: ScrollManifest[] = [
    ...['The Office.pdf', 'The Handbook.pdf', 'The Policy.pdf', 'The Agenda.pdf', 'The Checklist.pdf'].map((name, i) => ({
      fileId: `old-pdf-${i}`,
      provider: 'google' as const,
      name,
      mimeType: 'application/pdf',
      sizeBytes: 300_000,
      modifiedAt: '2026-12-03T12:00:00Z',
      sharedExternal: false,
    })),
    {
      fileId: 'fresh-atlas-key',
      provider: 'icloud',
      name: 'Atlas.key',
      mimeType: 'application/vnd.apple.keynote',
      sizeBytes: 1_100_000,
      modifiedAt: '2026-12-10T19:50:00Z',
      sharedExternal: false,
    },
  ];

  const ranked = rankScrollCandidates(
    candidates,
    {
      subject: 'Presentation',
      bodyText: 'Please send the presentation',
      nowIso: '2026-12-10T20:00:00Z',
    },
    5,
  );

  assert.equal(ranked.length, 5);
  assert.equal(ranked[0]?.scroll.fileId, 'fresh-atlas-key');
  assert.deepEqual(ranked[1]?.matchedKeywords, []);
});
