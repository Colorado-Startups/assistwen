import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SCROLL_INLINE_BYTES,
  SCROLL_UPLOAD_MAX_BYTES,
  classifyAttachmentPolicy,
  detectExternalRecipientLeak,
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
