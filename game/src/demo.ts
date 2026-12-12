export interface HandItem {
  readonly id: number;
  readonly message_id: string;
  readonly thread_key: string;
  readonly from_addr: string;
  readonly subject: string;
  readonly body_text?: string;
  readonly sender_class?: string;
}

export interface CalEvent {
  readonly event_uid: string;
  readonly title: string;
  readonly start_at: string;
  readonly end_at: string;
  readonly busy_status: string;
  readonly attendees?: readonly string[];
}

export interface SlotItem {
  readonly startAt: string;
  readonly endAt: string;
}

export interface ScrollItem {
  readonly file_id: string;
  readonly provider: string;
  readonly name: string;
  readonly shared_external: number;
  readonly size_bytes?: number;
}

export interface DemoContact {
  readonly email: string;
  readonly name: string;
  readonly orgDomain: string;
  readonly vipTier: number;
  readonly replyCount: number;
  readonly lastReplyAt: string;
}

export interface DemoNoiseSender {
  readonly addr: string;
  readonly count: number;
  readonly subject: string;
}

export interface DemoFocusCharter {
  readonly id: string;
  readonly label: string;
  readonly startHourUtc: number;
  readonly endHourUtc: number;
  readonly protected: boolean;
}

export const DEMO = {
  spire: { clarity_xp: 240, rank_key: 'Dawnlight', streak_days: 4, accuracy_shield: 1, culls_count: 1 },
  ownerDomain: 'example.com',
  hand: [
    { id: 1, message_id: 'm1', thread_key: 'q4-launch', from_addr: 'alex@partner.example.org', subject: 'Q4 Deck Review + 30m sync', body_text: 'Please review the Q4 slides and lock 30m Thursday morning.', sender_class: 'priority' },
    { id: 2, message_id: 'm2', thread_key: 'finance-tax', from_addr: 'billing@vendor.example.net', subject: 'Invoice #884 confirmation', body_text: 'Annual statement attached in portal.', sender_class: 'receipt' },
    { id: 3, message_id: 'm3', thread_key: 'promo-storm', from_addr: 'deals@storm.example.net', subject: 'Flash sale newsletter', body_text: 'List-Unsubscribe available.', sender_class: 'newsletter' },
    { id: 4, message_id: 'm4', thread_key: 'design-sync', from_addr: 'sam@example.com', subject: 'Calendar invite tweak', body_text: 'Can we move standup to 15:00 UTC?', sender_class: 'calendar' },
    { id: 5, message_id: 'm5', thread_key: 'board-memo', from_addr: 'chair@example.com', subject: 'Attach Q4 Brief PDF', body_text: 'Need the brief attached before Friday.', sender_class: 'priority' },
  ] as HandItem[],
  events: [
    { event_uid: 'ev1', title: 'Architecture Review', start_at: '2026-12-11T14:00:00Z', end_at: '2026-12-11T15:00:00Z', busy_status: 'busy', attendees: ['alex@partner.example.org'] },
    { event_uid: 'ev2', title: 'Customer Sync', start_at: '2026-12-11T16:30:00Z', end_at: '2026-12-11T17:30:00Z', busy_status: 'busy', attendees: ['sam@example.com'] },
  ] as CalEvent[],
  slots: [
    { startAt: '2026-12-11T15:15:00Z', endAt: '2026-12-11T15:45:00Z' },
    { startAt: '2026-12-11T18:00:00Z', endAt: '2026-12-11T18:30:00Z' },
    { startAt: '2026-12-11T19:00:00Z', endAt: '2026-12-11T19:30:00Z' },
  ] as SlotItem[],
  scrolls: [
    { file_id: 'g-q4', provider: 'google', name: 'Q4-Brief-v3.pdf', shared_external: 0, size_bytes: 940_000 },
    { file_id: 'o-budget', provider: 'onedrive', name: 'Budget-2027.xlsx', shared_external: 1, size_bytes: 4_800_000 },
    { file_id: 'i-notes', provider: 'icloud', name: 'Runbook-Notes.pages', shared_external: 0, size_bytes: 620_000 },
    { file_id: 'l-spec', provider: 'local', name: 'Board-Deck.key', shared_external: 0, size_bytes: 18_500_000 },
  ] as ScrollItem[],
  contacts: [
    { email: 'chair@example.com', name: 'Board Chair', orgDomain: 'example.com', vipTier: 3, replyCount: 16, lastReplyAt: '2026-12-11T11:30:00Z' },
    { email: 'alex@partner.example.org', name: 'Alex Rivera', orgDomain: 'partner.example.org', vipTier: 2, replyCount: 11, lastReplyAt: '2026-12-11T10:15:00Z' },
    { email: 'sam@example.com', name: 'Sam Chen', orgDomain: 'example.com', vipTier: 1, replyCount: 22, lastReplyAt: '2026-12-11T09:00:00Z' },
    { email: 'billing@vendor.example.net', name: 'Vendor Billing', orgDomain: 'vendor.example.net', vipTier: 0, replyCount: 3, lastReplyAt: '2026-12-09T14:00:00Z' },
  ] as DemoContact[],
  persona: {
    brevity: 4,
    warmth: 3,
    directness: 4,
    initiatives: ['Q4 Launch', 'Protect Deep Focus'],
    styleAttunementPct: 86,
    activeJokers: ['dawn_shield', 'vip_beacon', 'chrono_glass'],
    restDays: [] as string[],
  },
  deckPurityPct: 76,
  noiseSenders: [
    { addr: 'deals@storm.example.net', count: 14, subject: 'Flash sale newsletter' },
    { addr: 'digest@promo.example.org', count: 9, subject: 'Weekly marketing digest' },
  ] as DemoNoiseSender[],
  focusCharters: [
    { id: 'fc-am', label: 'Morning Deep Work', startHourUtc: 13, endHourUtc: 14, protected: true },
  ] as DemoFocusCharter[],
};
