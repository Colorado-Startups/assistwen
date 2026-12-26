// SPDX-License-Identifier: Apache-2.0
// Streamable HTTP /mcp JSON-RPC 2.0 handler over portable Sql storage.
// Strictly read + propose-only: stages plain-text proposals in approval_queue, never sends or mutates mail.

import {
  DEFAULT_PROTOCOL_VERSION,
  DUAL_SPEC_PROTOCOL_VERSIONS,
  LATEST_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
} from '@colorado-startups/character-kit/worker';
import type { Sql } from '../../src/store/sql.ts';
import { enqueueApproval, fetchMessageById, listCalendarWindow, listEligibleHandRows, threadKeyFor } from '../../src/store/messages.ts';
import { rankScrollCandidates, detectExternalRecipientLeak, type ScrollManifest } from '../../src/attachments/scrolls.ts';
import { DEFAULT_FOCUS_CHARTER, suggestThreeSlots, buildEventProposalFromThread, computeMeetingLoad } from '../../src/calendar/chrono.ts';
import { rankForClarity, rankProgressFraction } from '../../src/game/assistwen-model.ts';

export interface McpToolAnnotations {
  readonly readOnlyHint: boolean;
  readonly destructiveHint: boolean;
  readonly idempotentHint: boolean;
  readonly openWorldHint: boolean;
}

export interface McpToolSpec {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly annotations: McpToolAnnotations;
}

const READ_ONLY_ANNOTATIONS: McpToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const PROPOSE_ANNOTATIONS: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

type ToolHandler = (sql: Sql, args: Record<string, unknown>) => Promise<unknown> | unknown;

interface RegisteredTool {
  readonly spec: McpToolSpec;
  readonly handler: ToolHandler;
}

const REGISTRY: RegisteredTool[] = [];

function registerTool(
  name: string,
  spec: Omit<McpToolSpec, 'name'>,
  handler: ToolHandler,
): void {
  REGISTRY.push({ spec: { name, ...spec }, handler });
}

async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const buf = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

function toUtcIso(raw: string): string {
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) {
    throw new Error('Invalid ISO timestamp');
  }
  return d.toISOString();
}

function formatMessageRef(messageId: string, rowId: number): string {
  return `assistwen://message/${encodeURIComponent(messageId)}?row=${rowId}`;
}

function parseMessageRef(rawId: string): {
  readonly messageId: string;
  readonly rowId?: number;
  readonly accountId?: string;
  readonly folder?: string;
} {
  const prefix = 'assistwen://message/';
  if (!rawId.startsWith(prefix)) {
    return { messageId: rawId };
  }
  const rest = rawId.slice(prefix.length);
  const qIdx = rest.indexOf('?');
  const encodedId = qIdx >= 0 ? rest.slice(0, qIdx) : rest;
  const query = qIdx >= 0 ? rest.slice(qIdx + 1) : '';
  let messageId: string;
  try {
    messageId = decodeURIComponent(encodedId);
  } catch {
    throw new Error('Invalid message id URI');
  }
  if (!messageId) {
    throw new Error('Invalid message id URI');
  }
  if (!query) {
    return { messageId };
  }
  const params = new URLSearchParams(query);
  const rowRaw = params.get('row');
  let rowId: number | undefined;
  if (rowRaw !== null) {
    if (!/^[1-9]\d*$/.test(rowRaw)) {
      throw new Error('Invalid row parameter');
    }
    const parsed = Number(rowRaw);
    if (!Number.isSafeInteger(parsed)) {
      throw new Error('Invalid row parameter');
    }
    rowId = parsed;
  }
  const accountRaw = params.get('account');
  const folderRaw = params.get('folder');
  return {
    messageId,
    ...(rowId !== undefined ? { rowId } : {}),
    ...(accountRaw ? { accountId: accountRaw } : {}),
    ...(folderRaw ? { folder: folderRaw } : {}),
  };
}

export function clampFiniteInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function searchMessagesRows(sql: Sql, query: string, limit: number): Array<{
  readonly id: number;
  readonly message_id: string;
  readonly account_id: string;
  readonly from_addr: string;
  readonly subject: string;
  readonly date: string;
  readonly folder: string;
  readonly sender_class: string | null;
  readonly snip: string;
}> {
  return sql.all(
    `SELECT m.id, m.message_id, m.account_id, m.from_addr, m.subject, m.date, m.folder,
            m.sender_class, snippet(messages_fts, 1, '[', ']', '...', 20) AS snip
     FROM messages_fts f JOIN messages m ON m.id = f.rowid
     WHERE messages_fts MATCH ?
     ORDER BY rank LIMIT ?`,
    query,
    limit,
  );
}

registerTool('search_messages', {
  description: 'Full-text FTS5 search over indexed plain-text headers and message bodies.',
  inputSchema: {
    type: 'object',
    properties: { query: { type: 'string' }, limit: { type: 'number' } },
    required: ['query'],
  },
  annotations: READ_ONLY_ANNOTATIONS,
}, (sql, args) => {
  const query = typeof args['query'] === 'string' ? args['query'].trim() : '';
  if (!query) throw new Error('query is required');
  const limit = clampFiniteInt(args['limit'], 1, 100, 25);
  return searchMessagesRows(sql, query, limit);
});

registerTool('search', {
  description: 'OpenAI-compatible read-only FTS5 search returning { results: [{ id, title, url, text }] }.',
  inputSchema: {
    type: 'object',
    properties: { query: { type: 'string' }, limit: { type: 'number' } },
    required: ['query'],
  },
  annotations: READ_ONLY_ANNOTATIONS,
}, (sql, args) => {
  const query = typeof args['query'] === 'string' ? args['query'].trim() : '';
  if (!query) throw new Error('query is required');
  const limit = clampFiniteInt(args['limit'], 1, 100, 25);
  return {
    results: searchMessagesRows(sql, query, limit).map((r) => {
      const ref = formatMessageRef(r.message_id, r.id);
      return {
        id: ref,
        messageId: r.message_id,
        title: r.subject || '(No Subject)',
        url: ref,
        text: r.snip,
        fromAddr: r.from_addr,
        date: r.date,
        folder: r.folder,
        accountId: r.account_id,
      };
    }),
  };
});

registerTool('fetch', {
  description: 'OpenAI-compatible read-only fetch returning plain-text message content for a message id or assistwen:// URI.',
  inputSchema: {
    type: 'object',
    properties: { id: { type: 'string' } },
    required: ['id'],
  },
  annotations: READ_ONLY_ANNOTATIONS,
}, (sql, args) => {
  const rawId = typeof args['id'] === 'string' ? args['id'].trim() : '';
  if (!rawId) throw new Error('id is required');
  const ref = parseMessageRef(rawId);
  const row = fetchMessageById(sql, ref.messageId, {
    rowId: ref.rowId,
    accountId: ref.accountId,
    folder: ref.folder,
  });
  if (!row) throw new Error('Message not found');
  const canonicalRef = formatMessageRef(row.message_id, row.id);
  return {
    id: canonicalRef,
    title: row.subject || '(No Subject)',
    text: row.body_text ?? '',
    url: canonicalRef,
    metadata: {
      rowId: row.id,
      messageId: row.message_id,
      accountId: row.account_id,
      threadKey: row.thread_key,
      fromAddr: row.from_addr,
      date: row.date,
      folder: row.folder,
      isFromOwner: Boolean(row.is_from_owner),
    },
  };
});

registerTool('sender_history', {
  description: 'Return correspondence history for one email address across indexed accounts.',
  inputSchema: {
    type: 'object',
    properties: { address: { type: 'string' }, limit: { type: 'number' } },
    required: ['address'],
  },
  annotations: READ_ONLY_ANNOTATIONS,
}, (sql, args) => {
  const addr = typeof args['address'] === 'string' ? args['address'].trim() : '';
  if (!addr) throw new Error('address is required');
  const normalized = addr.toLowerCase();
  const limit = clampFiniteInt(args['limit'], 1, 200, 50);
  return sql.all(
    `SELECT message_id, account_id, from_addr, subject, date, folder, is_from_owner, substr(body_text, 1, 1000) AS excerpt
     FROM messages
     WHERE lower(trim(from_addr)) = ?
        OR (CASE WHEN json_valid(to_addrs) AND json_type(to_addrs) = 'array'
                 THEN EXISTS (SELECT 1 FROM json_each(to_addrs) je WHERE je.type = 'text' AND lower(trim(je.value)) = ?)
                 ELSE 0 END) = 1
     ORDER BY date ASC LIMIT ?`,
    normalized,
    normalized,
    limit,
  );
});

registerTool('get_thread', {
  description: 'Fetch all messages in one thread ordered chronologically.',
  inputSchema: {
    type: 'object',
    properties: { threadKey: { type: 'string' } },
    required: ['threadKey'],
  },
  annotations: READ_ONLY_ANNOTATIONS,
}, (sql, args) => {
  const key = typeof args['threadKey'] === 'string' ? threadKeyFor(args['threadKey']) : '';
  if (!key) throw new Error('threadKey is required');
  return sql.all(
    `SELECT message_id, account_id, from_addr, subject, date, folder, is_from_owner, body_text
     FROM messages WHERE thread_key = ? ORDER BY date ASC`,
    key,
  );
});

registerTool('list_hand', {
  description: 'List up to 5 highest-priority inbox items awaiting triage or reply.',
  inputSchema: { type: 'object', properties: { limit: { type: 'number' } } },
  annotations: READ_ONLY_ANNOTATIONS,
}, (sql, args) => {
  const limit = clampFiniteInt(args['limit'], 1, 25, 5);
  return listEligibleHandRows(sql, { limit, includePreview: true, personalFirst: true });
});

registerTool('propose_reply', {
  description: 'Stage a plain-text reply draft into approval_queue behind Wax Seal owner confirmation.',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      toAddr: { type: 'string' },
      subject: { type: 'string' },
      bodyText: { type: 'string' },
    },
    required: ['toAddr', 'subject', 'bodyText'],
  },
  annotations: PROPOSE_ANNOTATIONS,
}, async (sql, args) => {
  const toAddr = (typeof args['toAddr'] === 'string' ? args['toAddr'] : '').replace(/[\r\n]/g, ' ').trim();
  const subject = (typeof args['subject'] === 'string' ? args['subject'] : '').replace(/[\r\n]/g, ' ').trim();
  const bodyText = typeof args['bodyText'] === 'string' ? args['bodyText'] : '';
  if (!toAddr || !subject || !bodyText) throw new Error('toAddr, subject, and bodyText are required');
  const id = typeof args['id'] === 'string' && args['id'].trim() ? args['id'].trim() : `rep_${crypto.randomUUID()}`;
  const payloadText = `To: ${toAddr}\nSubject: ${subject}\n\n${bodyText}`;
  const digestSha256 = await sha256Hex(payloadText);
  enqueueApproval(sql, { id, kind: 'reply', title: subject, payloadText, digestSha256 });
  const row = sql.all<{ state: string; digest_sha256: string }>(
    'SELECT state, digest_sha256 FROM approval_queue WHERE id = ?',
    id,
  )[0];
  return {
    id,
    state: row?.state ?? 'pending',
    digestSha256: row?.digest_sha256 ?? digestSha256,
    requiresOwnerApproval: true,
  };
});

function loadCalendarEventsForWindow(
  sql: Sql,
  winStartIso: string,
  winEndIso: string,
): Array<{ startAt: string; endAt: string; busyStatus: string }> {
  // Widen SQL prefilter +/-24h in case legacy rows carry offsets, then normalize all instants to UTC before overlap math.
  const padStart = new Date(Date.parse(winStartIso) - 86_400_000).toISOString();
  const padEnd = new Date(Date.parse(winEndIso) + 86_400_000).toISOString();
  const rows = listCalendarWindow(sql, padStart, padEnd);
  return rows
    .map((r) => {
      const sMs = Date.parse(String(r['start_at']));
      const eMs = Date.parse(String(r['end_at']));
      if (!Number.isFinite(sMs) || !Number.isFinite(eMs)) return null;
      return {
        startAt: new Date(sMs).toISOString(),
        endAt: new Date(eMs).toISOString(),
        busyStatus: String(r['busy_status'] ?? 'busy'),
      };
    })
    .filter((ev): ev is { startAt: string; endAt: string; busyStatus: string } => ev !== null);
}

registerTool('suggest_calendar_slots', {
  description: 'Read-only Chrono Calendar slot discovery and daily 70% load assessment without staging approvals.',
  inputSchema: {
    type: 'object',
    properties: {
      windowStart: { type: 'string' },
      windowEnd: { type: 'string' },
      durationMinutes: { type: 'number' },
    },
    required: ['windowStart', 'windowEnd'],
  },
  annotations: READ_ONLY_ANNOTATIONS,
}, (sql, args) => {
  const winStartIso = toUtcIso(typeof args['windowStart'] === 'string' ? args['windowStart'] : '');
  const winEndIso = toUtcIso(typeof args['windowEnd'] === 'string' ? args['windowEnd'] : '');
  const duration = clampFiniteInt(args['durationMinutes'], 5, 480, 30);
  const events = loadCalendarEventsForWindow(sql, winStartIso, winEndIso);
  const rawSlots = suggestThreeSlots(events, winStartIso, winEndIso, duration);
  const load = computeMeetingLoad(events, winStartIso.slice(0, 10));
  const slots = rawSlots.map((slot) => {
    const slotDayLoad = computeMeetingLoad(events, slot.startAt.slice(0, 10));
    const slotMins = Math.round((Date.parse(slot.endAt) - Date.parse(slot.startAt)) / 60_000);
    const projectedLoadRatio = Number(((slotDayLoad.busyMinutes + slotMins) / slotDayLoad.workMinutes).toFixed(4));
    return {
      ...slot,
      projectedLoadRatio,
      overCapWarning: slotDayLoad.overCapWarning || projectedLoadRatio >= DEFAULT_FOCUS_CHARTER.meetingCapRatio,
    };
  });
  return { slots, load };
});

registerTool('propose_calendar_slots', {
  description: 'Stage an explicitly selected conflict-free Chrono Calendar slot into approval_queue after load review.',
  inputSchema: {
    type: 'object',
    properties: {
      subject: { type: 'string' },
      fromAddr: { type: 'string' },
      ownerAddr: { type: 'string' },
      windowStart: { type: 'string' },
      windowEnd: { type: 'string' },
      durationMinutes: { type: 'number' },
      selectedSlotStart: { type: 'string' },
      selectedSlotId: { type: 'string' },
      allowOverCap: { type: 'boolean' },
      extraAttendees: { type: 'array', items: { type: 'string' } },
    },
    required: ['subject', 'fromAddr', 'ownerAddr', 'windowStart', 'windowEnd'],
  },
  annotations: PROPOSE_ANNOTATIONS,
}, async (sql, args) => {
  const subject = (typeof args['subject'] === 'string' ? args['subject'] : '').replace(/[\r\n]/g, ' ').trim();
  const fromAddr = (typeof args['fromAddr'] === 'string' ? args['fromAddr'] : '').replace(/[\r\n]/g, ' ').trim();
  const ownerAddr = (typeof args['ownerAddr'] === 'string' ? args['ownerAddr'] : '').replace(/[\r\n]/g, ' ').trim();
  const winStartIso = toUtcIso(typeof args['windowStart'] === 'string' ? args['windowStart'] : '');
  const winEndIso = toUtcIso(typeof args['windowEnd'] === 'string' ? args['windowEnd'] : '');
  const duration = clampFiniteInt(args['durationMinutes'], 5, 480, 30);
  const extraAttendees = Array.isArray(args['extraAttendees'])
    ? args['extraAttendees']
        .filter((x): x is string => typeof x === 'string')
        .map((x) => x.replace(/[\r\n]/g, ' ').trim())
        .filter(Boolean)
    : undefined;
  const events = loadCalendarEventsForWindow(sql, winStartIso, winEndIso);
  const load = computeMeetingLoad(events, winStartIso.slice(0, 10));
  const slots = suggestThreeSlots(events, winStartIso, winEndIso, duration);
  if (slots.length === 0) {
    return { staged: false, reason: 'no_open_slots', slots: [], load, proposal: null };
  }

  const rawSelectedStart = typeof args['selectedSlotStart'] === 'string' ? args['selectedSlotStart'].trim() : '';
  const rawSelectedId = typeof args['selectedSlotId'] === 'string' ? args['selectedSlotId'].trim() : '';
  if (!rawSelectedStart && !rawSelectedId) {
    return { staged: false, reason: 'selection_required', slots, load, proposal: null };
  }

  const selectedStartIso = rawSelectedStart ? toUtcIso(rawSelectedStart) : '';
  const matchedSlot = slots.find((slot) => {
    if (rawSelectedId && slot.id !== rawSelectedId) return false;
    if (selectedStartIso && slot.startAt !== selectedStartIso) return false;
    return true;
  });
  if (!matchedSlot) {
    throw new Error('Selected slot is not available in the requested window');
  }

  const proposal = buildEventProposalFromThread({
    subject,
    fromAddr,
    ...(extraAttendees ? { extraAttendees } : {}),
    ownerAddr,
    slot: matchedSlot,
    existingDayEvents: events,
  });
  if (proposal.overCapWarning && args['allowOverCap'] !== true) {
    return {
      staged: false,
      reason: 'over_cap_review_required',
      slots,
      load,
      proposal,
      overCapWarning: true,
    };
  }

  const id = `cal_${crypto.randomUUID()}`;
  const payloadText = `Event: ${proposal.title}\nWhen: ${proposal.startAt} to ${proposal.endAt}\nAttendees: ${proposal.attendees.join(', ')}`;
  const digestSha256 = await sha256Hex(payloadText);
  enqueueApproval(sql, { id, kind: 'calendar', title: proposal.title, payloadText, digestSha256 });
  return {
    id,
    staged: true,
    slots,
    selectedSlot: matchedSlot,
    proposal,
    state: 'pending',
    digestSha256,
    requiresOwnerApproval: true,
  };
});

registerTool('suggest_scrolls', {
  description: 'Rank recent Drive Scroll manifests and inspect recipients for external-domain leaks.',
  inputSchema: {
    type: 'object',
    properties: {
      subject: { type: 'string' },
      bodyText: { type: 'string' },
      recipientAddrs: { type: 'array', items: { type: 'string' } },
      ownerOrgDomain: { type: 'string' },
    },
    required: ['subject'],
  },
  annotations: READ_ONLY_ANNOTATIONS,
}, (sql, args) => {
  const subject = typeof args['subject'] === 'string' ? args['subject'] : '';
  const bodyText = typeof args['bodyText'] === 'string' ? args['bodyText'] : '';
  const recipients = Array.isArray(args['recipientAddrs'])
    ? args['recipientAddrs'].filter((x): x is string => typeof x === 'string')
    : [];
  const ownerOrg = typeof args['ownerOrgDomain'] === 'string' ? args['ownerOrgDomain'] : 'example.com';

  const rows = sql.all<{
    file_id: string;
    provider: 'google' | 'onedrive' | 'icloud' | 'local';
    name: string;
    mime_type: string;
    size_bytes: number;
    modified_at: string;
    web_url: string | null;
    shared_external: number;
  }>('SELECT file_id, provider, name, mime_type, size_bytes, modified_at, web_url, shared_external FROM scroll_manifests ORDER BY modified_at DESC LIMIT 30');

  const scrolls: ScrollManifest[] = rows.map((r) => ({
    fileId: r.file_id,
    provider: r.provider,
    name: r.name,
    mimeType: r.mime_type,
    sizeBytes: r.size_bytes,
    modifiedAt: r.modified_at,
    ...(r.web_url ? { webUrl: r.web_url } : {}),
    sharedExternal: Boolean(r.shared_external),
  }));

  return rankScrollCandidates(scrolls, { subject, bodyText }).map((ranked) => ({
    ...ranked,
    leakCheck: detectExternalRecipientLeak(ranked.scroll, recipients, ownerOrg),
  }));
});

registerTool('spire_status', {
  description: 'Return Mirror Spire Clarity XP, Light Rank, endowed progress, and Accuracy Shield count.',
  inputSchema: { type: 'object', properties: {} },
  annotations: READ_ONLY_ANNOTATIONS,
}, (sql) => {
  const row = sql.all<{
    clarity_xp: number;
    streak_days: number;
    accuracy_shield: number;
    culls_count: number;
  }>('SELECT clarity_xp, streak_days, accuracy_shield, culls_count FROM game_profile WHERE id = 1')[0];
  const clarityXp = row?.clarity_xp ?? 0;
  return {
    clarityXp,
    rank: rankForClarity(clarityXp),
    progressFraction: rankProgressFraction(clarityXp),
    streakDays: row?.streak_days ?? 1,
    accuracyShield: row?.accuracy_shield ?? 1,
    cullsCount: row?.culls_count ?? 0,
  };
});

registerTool('list_approvals', {
  description: 'List pending Wax Seal items awaiting explicit owner confirmation in Assistwen App.',
  inputSchema: { type: 'object', properties: {} },
  annotations: READ_ONLY_ANNOTATIONS,
}, (sql) =>
  sql.all(
    "SELECT id, kind, title, digest_sha256, state, created_at FROM approval_queue WHERE state IN ('pending', 'sealed') ORDER BY created_at DESC LIMIT 25",
  ),
);

const DEFAULT_ALLOWED_SCOPES: ReadonlySet<string> = new Set(['assistwen:read', 'assistwen:propose']);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

async function dispatchToolCall(
  sql: Sql,
  id: unknown,
  params: unknown,
  scopes: ReadonlySet<string>,
  useModernEnvelope: boolean = false,
): Promise<Record<string, unknown>> {
  if (!isPlainObject(params) || typeof params['name'] !== 'string') {
    return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid params' } };
  }
  const rawArgs = params['arguments'] ?? {};
  if (!isPlainObject(rawArgs)) {
    return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Tool arguments must be an object' } };
  }
  const entry = REGISTRY.find((t) => t.spec.name === params['name']);
  if (!entry) {
    return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown tool: ${params['name']}` } };
  }
  const requiredScope = entry.spec.annotations.readOnlyHint ? 'assistwen:read' : 'assistwen:propose';
  if (!scopes.has(requiredScope)) {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32003, message: `Insufficient OAuth scope: ${requiredScope} required` },
    };
  }
  try {
    const result = await entry.handler(sql, rawArgs);
    return {
      jsonrpc: '2.0',
      id,
      result: useModernEnvelope
        ? { resultType: 'complete', content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] }
        : { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] },
    };
  } catch {
    return {
      jsonrpc: '2.0',
      id,
      result: useModernEnvelope
        ? { resultType: 'complete', isError: true, content: [{ type: 'text', text: 'Invalid tool arguments or store state' }] }
        : { isError: true, content: [{ type: 'text', text: 'Invalid tool arguments or store state' }] },
    };
  }
}

function extractMetaProtocolVersion(rpc: unknown): string {
  if (!isPlainObject(rpc) || !isPlainObject(rpc['params'])) return '';
  const meta = rpc['params']['_meta'];
  if (!isPlainObject(meta) || typeof meta['io.modelcontextprotocol/protocolVersion'] !== 'string') {
    return '';
  }
  return meta['io.modelcontextprotocol/protocolVersion'].trim();
}

function decodeMcpNameHeader(raw: string | null): string | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('=?base64?')) return trimmed;
  const match = /^=\?base64\?([A-Za-z0-9+/=]+)\?=$/.exec(trimmed);
  if (!match || !match[1]) return null;
  try {
    const binary = atob(match[1]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function negotiateInitializeVersion(params: unknown): string {
  const rawParams = isPlainObject(params) ? params : {};
  const reqVer = typeof rawParams['protocolVersion'] === 'string' ? rawParams['protocolVersion'].trim() : '';
  return SUPPORTED_PROTOCOL_VERSIONS.includes(reqVer) ? reqVer : DEFAULT_PROTOCOL_VERSION;
}

type ProtocolResolution =
  | { readonly ok: true; readonly version: string }
  | { readonly ok: false; readonly error: Record<string, unknown> };

function resolveRequestProtocol(
  request: Request,
  rpc: unknown,
  legacyFallbackVersion: string = DEFAULT_PROTOCOL_VERSION,
): ProtocolResolution {
  if (!isPlainObject(rpc) || rpc['jsonrpc'] !== '2.0' || typeof rpc['method'] !== 'string') {
    return { ok: true, version: legacyFallbackVersion };
  }
  const id = rpc['id'] ?? null;
  const method = rpc['method'];
  const isNotification = !Object.prototype.hasOwnProperty.call(rpc, 'id') || rpc['id'] === undefined;
  if (isNotification || method === 'notifications/initialized') {
    return { ok: true, version: legacyFallbackVersion };
  }
  if (method === 'initialize') {
    return { ok: true, version: negotiateInitializeVersion(rpc['params']) };
  }

  const headerVersion = request.headers.get('mcp-protocol-version')?.trim() || '';
  const metaVersion = extractMetaProtocolVersion(rpc);

  if (headerVersion && !DUAL_SPEC_PROTOCOL_VERSIONS.includes(headerVersion)) {
    return {
      ok: false,
      error: {
        jsonrpc: '2.0',
        id,
        error: {
          code: -32022,
          message: 'UnsupportedProtocolVersion',
          data: { supported: [...DUAL_SPEC_PROTOCOL_VERSIONS], requested: headerVersion },
        },
      },
    };
  }
  if (metaVersion && !DUAL_SPEC_PROTOCOL_VERSIONS.includes(metaVersion)) {
    return {
      ok: false,
      error: {
        jsonrpc: '2.0',
        id,
        error: {
          code: -32022,
          message: 'UnsupportedProtocolVersion',
          data: { supported: [...DUAL_SPEC_PROTOCOL_VERSIONS], requested: metaVersion },
        },
      },
    };
  }
  if (headerVersion && metaVersion && headerVersion !== metaVersion) {
    return {
      ok: false,
      error: {
        jsonrpc: '2.0',
        id,
        error: {
          code: -32020,
          message: 'HeaderMismatch',
          data: { headerVersion, metaVersion },
        },
      },
    };
  }

  if (headerVersion === LATEST_PROTOCOL_VERSION || metaVersion === LATEST_PROTOCOL_VERSION) {
    if (headerVersion !== LATEST_PROTOCOL_VERSION || metaVersion !== LATEST_PROTOCOL_VERSION) {
      return {
        ok: false,
        error: {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32020,
            message: 'HeaderMismatch',
            data: { reason: `${LATEST_PROTOCOL_VERSION} requests require matching MCP-Protocol-Version header and _meta` },
          },
        },
      };
    }
    const mcpMethod = request.headers.get('mcp-method')?.trim() || '';
    if (mcpMethod !== method) {
      return {
        ok: false,
        error: {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32020,
            message: 'HeaderMismatch',
            data: { reason: 'Mcp-Method must match JSON-RPC method' },
          },
        },
      };
    }
    if (method === 'tools/call') {
      const toolName = isPlainObject(rpc['params']) && typeof rpc['params']['name'] === 'string'
        ? rpc['params']['name']
        : '';
      const decodedName = decodeMcpNameHeader(request.headers.get('mcp-name'));
      if (decodedName === null || decodedName !== toolName) {
        return {
          ok: false,
          error: {
            jsonrpc: '2.0',
            id,
            error: {
              code: -32020,
              message: 'HeaderMismatch',
              data: { reason: 'Mcp-Name must match tools/call params.name' },
            },
          },
        };
      }
    }
    return { ok: true, version: LATEST_PROTOCOL_VERSION };
  }

  return { ok: true, version: headerVersion || metaVersion || legacyFallbackVersion };
}

const SERVER_INFO = { name: 'assistwen-spire-mcp', version: '1.1.0' } as const;

async function dispatchSingle(
  sql: Sql,
  rpc: unknown,
  scopes: ReadonlySet<string> = DEFAULT_ALLOWED_SCOPES,
  requestProtocolVersion: string = DEFAULT_PROTOCOL_VERSION,
): Promise<Record<string, unknown> | null> {
  const id = isPlainObject(rpc) ? (rpc['id'] ?? null) : null;
  if (!isPlainObject(rpc) || rpc['jsonrpc'] !== '2.0' || typeof rpc['method'] !== 'string') {
    return { jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid Request' } };
  }
  const isNotification = !Object.prototype.hasOwnProperty.call(rpc, 'id') || rpc['id'] === undefined;
  const method = rpc['method'];
  if (isNotification || method === 'notifications/initialized') return null;
  if (method === 'server/discover') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        resultType: 'complete',
        ttlMs: 0,
        cacheScope: 'private',
        protocolVersion: LATEST_PROTOCOL_VERSION,
        supportedVersions: [...DUAL_SPEC_PROTOCOL_VERSIONS],
        supportedProtocolVersions: [...DUAL_SPEC_PROTOCOL_VERSIONS],
        serverInfo: SERVER_INFO,
        capabilities: { tools: {} },
        _meta: { 'io.modelcontextprotocol/serverInfo': SERVER_INFO },
      },
    };
  }
  const useModernEnvelope = requestProtocolVersion === LATEST_PROTOCOL_VERSION;
  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: negotiateInitializeVersion(rpc['params']),
        serverInfo: SERVER_INFO,
        capabilities: { tools: {} },
      },
    };
  }
  if (method === 'ping') return { jsonrpc: '2.0', id, result: useModernEnvelope ? { resultType: 'complete' } : {} };
  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: useModernEnvelope
        ? { resultType: 'complete', ttlMs: 0, cacheScope: 'private', tools: REGISTRY.map((r) => r.spec) }
        : { tools: REGISTRY.map((r) => r.spec) },
    };
  }
  if (method === 'tools/call') return dispatchToolCall(sql, id, rpc['params'], scopes, useModernEnvelope);
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
}

function jsonResp(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'x-content-type-options': 'nosniff',
    },
  });
}

/** Handles Streamable HTTP POST /mcp with JSON-RPC 2.0 single and batch dispatch. */
export async function handleMcpRequest(
  sql: Sql,
  request: Request,
  scopes: ReadonlySet<string> = DEFAULT_ALLOWED_SCOPES,
): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { allow: 'POST, OPTIONS' } });
  }
  if (request.method !== 'POST') {
    return jsonResp({ error: 'Method not allowed; use POST /mcp' }, 405);
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResp({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400);
  }
  if (Array.isArray(body)) {
    if (body.length === 0) {
      return jsonResp({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } }, 400);
    }
    const batchInit = body.find((item) => isPlainObject(item) && item['method'] === 'initialize');
    const initNegotiated = batchInit ? resolveRequestProtocol(request, batchInit) : null;
    const legacyFallback = initNegotiated && initNegotiated.ok && initNegotiated.version !== LATEST_PROTOCOL_VERSION
      ? initNegotiated.version
      : DEFAULT_PROTOCOL_VERSION;
    const items = await Promise.all(
      body.map((item) => {
        const resolved = resolveRequestProtocol(request, item, legacyFallback);
        if (!resolved.ok) return resolved.error;
        return dispatchSingle(sql, item, scopes, resolved.version);
      }),
    );
    const out = items.filter((r): r is Record<string, unknown> => r !== null);
    return out.length > 0 ? jsonResp(out, 200) : new Response(null, { status: 202 });
  }
  const resolved = resolveRequestProtocol(request, body);
  if (!resolved.ok) {
    return jsonResp(resolved.error, 400);
  }
  const single = await dispatchSingle(sql, body, scopes, resolved.version);
  if (single === null) return new Response(null, { status: 202 });
  return jsonResp(single, 200);
}
