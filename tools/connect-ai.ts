#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Configure AI Desktop Apps for Assistwen Remote /mcp (OAuth 2.1 DCR + PKCE S256).

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isBlockedPrcHost } from '@colorado-startups/character-kit/pack';
import { AI_CLIENTS, renderClientRecipe, type AiClientEntry } from '@colorado-startups/character-kit/registry';

export type AllowedClient = string;

interface ClientSpec {
  readonly id: AllowedClient;
  readonly entry: AiClientEntry;
}

const EXCLUDED_CONFIG_PREFIXES = ['.cursor/', '.codeium/'];

function buildSpecs(): readonly ClientSpec[] {
  const specs: ClientSpec[] = [];
  for (const entry of AI_CLIENTS) {
    if (
      entry.configFormat === 'portal' ||
      entry.aliases.includes('ollmcp') ||
      EXCLUDED_CONFIG_PREFIXES.some((p) => entry.configPath.includes(p))
    ) {
      continue;
    }
    if (entry.aliases.includes('agy')) {
      specs.unshift({ id: entry.id, entry });
      continue;
    }
    if (entry.id.endsWith('-copilot')) {
      specs.push({ id: 'copilot', entry });
      continue;
    }
    if (entry.id === 'openai') {
      for (const alias of entry.aliases) specs.push({ id: alias, entry });
      continue;
    }
    specs.push({ id: entry.id, entry });
    if (entry.aliases.includes('anythingllm')) {
      specs.push({ id: 'anythingllm', entry });
    }
  }
  return specs;
}

const CLIENT_SPECS: readonly ClientSpec[] = buildSpecs();
const SPEC_BY_ID = new Map<string, ClientSpec>(CLIENT_SPECS.map((s) => [s.id, s]));

export const ALLOWED_CLIENTS: readonly AllowedClient[] = Object.freeze(CLIENT_SPECS.map((s) => s.id));

const AGY_ENTRY = AI_CLIENTS.find((c) => c.aliases.includes('agy'))!;

function buildAliases(): Readonly<Record<string, AllowedClient>> {
  const out: Record<string, AllowedClient> = {};
  const openAiEntry = AI_CLIENTS.find((c) => c.id === 'openai');
  const primaryOpenAiAlias = openAiEntry?.aliases.find((a) => a !== 'codex') ?? openAiEntry?.aliases[0];
  if (primaryOpenAiAlias) out['openai'] = primaryOpenAiAlias;
  const codexEntry = AI_CLIENTS.find((c) => c.id === 'codex');
  if (codexEntry) {
    for (const a of codexEntry.aliases) out[a] = codexEntry.id;
  }
  const xAiEntry = AI_CLIENTS.find((c) => c.id === 'grok');
  if (xAiEntry) out['xai'] = xAiEntry.id;
  return out;
}

const CLIENT_ALIASES: Readonly<Record<string, AllowedClient>> = buildAliases();

export interface ClientOptions {
  readonly configPath?: string;
  readonly homeDir?: string;
  readonly platform?: NodeJS.Platform;
  readonly appData?: string;
  readonly cwd?: string;
  readonly dryRun?: boolean;
}

export interface ConnectResult {
  readonly ok: true;
  readonly dryRun: boolean;
  readonly client: AllowedClient;
  readonly path: string;
  readonly mcpUrl: string;
  readonly backupPath?: string | null;
  readonly content: string;
}

export interface UninstallResult {
  readonly ok: true;
  readonly dryRun: boolean;
  readonly client: AllowedClient;
  readonly path: string;
  readonly changed: boolean;
  readonly backupPath?: string | null;
  readonly content?: string;
}

function isPrivateOrLoopbackHost(host: string): boolean {
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return true;
  }
  const bare = host.replace(/^\[|\]$/g, '');
  if (
    bare.includes(':') &&
    (bare === '::1' ||
      bare === '::' ||
      bare.startsWith('fc') ||
      bare.startsWith('fd') ||
      bare.startsWith('fe80:') ||
      bare.startsWith('::ffff:'))
  ) {
    return true;
  }
  const parts = bare.split('.');
  if (parts.length === 4 && parts.every((p) => /^\d+$/.test(p) && Number(p) <= 255)) {
    const nums = parts.map(Number);
    const a = nums[0] ?? 0;
    const b = nums[1] ?? 0;
    if (
      a === 127 ||
      a === 10 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    ) {
      return true;
    }
  }
  return false;
}

export function validateMcpUrl(rawUrl: string): string {
  let u: URL;
  try {
    u = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('Invalid MCP endpoint URL');
  }
  if (u.protocol !== 'https:') throw new Error('MCP endpoint must use https://');
  if (u.username || u.password) throw new Error('MCP endpoint URL must not include credentials');
  const host = u.hostname.toLowerCase().replace(/\.+$/, '');
  if (!host || host.endsWith('.cn') || isBlockedPrcHost(host) || isPrivateOrLoopbackHost(host)) {
    throw new Error(`Disallowed MCP host: ${host || 'empty'}`);
  }
  const port = u.port ? `:${u.port}` : '';
  const cleanPath =
    u.pathname === '/'
      ? '/mcp'
      : u.pathname.endsWith('/mcp')
        ? u.pathname
        : `${u.pathname.replace(/\/+$/, '')}/mcp`;
  return `https://${host}${port}${cleanPath}`;
}

export function normalizeClient(client: string): AllowedClient {
  const raw = String(client || '').trim().toLowerCase();
  const id = CLIENT_ALIASES[raw] ?? raw;
  if (!SPEC_BY_ID.has(id)) {
    throw new Error(`Unsupported AI client: ${client}`);
  }
  return id;
}

export function resolveClientPath(client: string, options: ClientOptions = {}): string {
  const id = normalizeClient(client);
  if (options.configPath) return path.resolve(options.configPath);
  const home = options.homeDir || os.homedir();
  const platform = options.platform || process.platform;
  const appData = options.appData || process.env['APPDATA'] || path.join(home, 'AppData', 'Roaming');

  if (id === 'claude') {
    if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
    if (platform === 'win32') return path.join(appData, 'Claude', 'claude_desktop_config.json');
    return path.join(home, '.config', 'Claude', 'claude_desktop_config.json');
  }
  if (id === 'anythingllm') {
    if (platform === 'darwin') {
      return path.join(home, 'Library', 'Application Support', 'anythingllm-desktop', 'storage', 'plugins', 'anythingllm_mcp_servers.json');
    }
    if (platform === 'win32') {
      return path.join(appData, 'anythingllm-desktop', 'storage', 'plugins', 'anythingllm_mcp_servers.json');
    }
    return path.join(home, '.config', 'anythingllm-desktop', 'storage', 'plugins', 'anythingllm_mcp_servers.json');
  }
  if (id === 'copilot') {
    return path.resolve(options.cwd || process.cwd(), '.vscode', 'mcp.json');
  }
  const spec = SPEC_BY_ID.get(id)!;
  if (spec.entry.configPath.endsWith('/mcp_config.json') && spec.entry.id !== AGY_ENTRY.id) {
    return path.join(home, '.config', spec.id, 'mcp.json');
  }
  const rel = spec.entry.configPath.startsWith('~/') ? spec.entry.configPath.slice(2) : spec.entry.configPath;
  return path.join(home, ...rel.split('/'));
}

export function stripJsoncComments(source: string): string {
  let noComments = '';
  let inStr = false;
  let quote = '';
  let escaped = false;

  for (let i = 0; i < source.length; i++) {
    const ch = source[i] ?? '';
    const next = source[i + 1] ?? '';
    if (inStr) {
      noComments += ch;
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === quote) inStr = false;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = true;
      quote = ch;
      noComments += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i++;
      if (i < source.length) noComments += '\n';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i++;
      i += 1;
      continue;
    }
    noComments += ch;
  }

  let clean = '';
  inStr = false;
  escaped = false;
  for (let i = 0; i < noComments.length; i++) {
    const ch = noComments[i] ?? '';
    if (inStr) {
      clean += ch;
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === quote) inStr = false;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = true;
      quote = ch;
      clean += ch;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < noComments.length && /\s/.test(noComments[j] ?? '')) j++;
      if (noComments[j] === '}' || noComments[j] === ']') continue;
    }
    clean += ch;
  }
  return clean;
}

function entryForJsonClient(
  client: AllowedClient,
  mcpUrl: string,
): { readonly rootKey: string; readonly value: Record<string, unknown> } {
  if (client === AGY_ENTRY.id) return { rootKey: 'mcpServers', value: { serverUrl: mcpUrl } };
  if (client === 'gemini') return { rootKey: 'mcpServers', value: { httpUrl: mcpUrl } };
  if (client === 'claude') return { rootKey: 'mcpServers', value: { type: 'http', url: mcpUrl } };
  if (client === 'copilot') return { rootKey: 'servers', value: { type: 'http', url: mcpUrl } };
  if (client === 'anythingllm') return { rootKey: 'mcpServers', value: { type: 'streamable', url: mcpUrl } };

  const spec = SPEC_BY_ID.get(client);
  if (!spec || spec.entry.configFormat !== 'json') {
    throw new Error(`No JSON schema for ${client}`);
  }
  const rendered = renderClientRecipe(spec.entry, {
    slug: 'assistwen',
    name: 'Assistwen',
    mcpUrl: 'https://assistwen.example.workers.dev/mcp',
  });
  const parsed = JSON.parse(rendered.remoteConfig) as Record<string, Record<string, Record<string, unknown>>>;
  const rootKey = Object.keys(parsed)[0] ?? 'mcpServers';
  const entryValue: Record<string, unknown> = { ...(parsed[rootKey]?.['assistwen'] ?? {}), url: mcpUrl };
  if (rootKey === 'mcp') entryValue['oauth'] = {};
  return { rootKey, value: entryValue };
}

export function mergeJsonConfig(existingText: string, client: string, mcpUrl: string, uninstall = false): string {
  const id = normalizeClient(client);
  const cleaned = existingText && existingText.trim() ? stripJsoncComments(existingText) : '{}';
  const parsed = JSON.parse(cleaned) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Invalid JSON root object for ${id}`);
  }
  const { rootKey, value } = entryForJsonClient(id, mcpUrl || 'https://example.workers.dev/mcp');
  const next = { ...(parsed as Record<string, unknown>) };
  const rawSection = next[rootKey];
  const section =
    rawSection && typeof rawSection === 'object' && !Array.isArray(rawSection)
      ? { ...(rawSection as Record<string, unknown>) }
      : {};
  if (uninstall) {
    if (!Object.hasOwn(section, 'assistwen')) {
      return existingText;
    }
    delete section['assistwen'];
  } else {
    section['assistwen'] = value;
  }
  next[rootKey] = section;
  return `${JSON.stringify(next, null, 2)}\n`;
}

export function mergeGooseYaml(existingText: string, mcpUrl: string, uninstall = false): string {
  const lines = existingText ? existingText.replace(/\r\n/g, '\n').split('\n') : [];
  if (lines.length && lines[lines.length - 1] === '') lines.pop();

  const extIdx = lines.findIndex((l) => /^extensions:\s*(\{\}\s*)?(#.*)?$/.test(l));
  if (extIdx === -1) {
    if (uninstall) return `${lines.join('\n')}${lines.length ? '\n' : ''}`;
    const block = [
      'extensions:',
      '  assistwen:',
      '    type: streamable_http',
      `    uri: ${mcpUrl}`,
      '    enabled: true',
    ];
    return `${[...lines, ...block].join('\n')}\n`;
  }

  let extEnd = extIdx + 1;
  while (
    extEnd < lines.length &&
    (/^\s+/.test(lines[extEnd] ?? '') ||
      (lines[extEnd] ?? '').trim() === '' ||
      (lines[extEnd] ?? '').trimStart().startsWith('#'))
  ) {
    extEnd++;
  }

  const section = lines.slice(extIdx + 1, extEnd);
  const filtered: string[] = [];
  let skipping = false;
  for (const line of section) {
    if (/^  [a-zA-Z0-9_-]+:/.test(line)) {
      skipping = line.startsWith('  assistwen:');
      if (skipping) continue;
    } else if (skipping && (/^    /.test(line) || line.trim() === '')) {
      continue;
    } else {
      skipping = false;
    }
    filtered.push(line);
  }

  const addition = uninstall
    ? []
    : ['  assistwen:', '    type: streamable_http', `    uri: ${mcpUrl}`, '    enabled: true'];

  const combined = [...filtered, ...addition];
  const hasEntries = combined.some((l) => l.trim() !== '' && !l.trimStart().startsWith('#'));
  const headerLine = hasEntries ? 'extensions:' : 'extensions: {}';
  const out = [...lines.slice(0, extIdx), headerLine, ...(hasEntries ? combined : []), ...lines.slice(extEnd)];
  return `${out.join('\n')}\n`;
}

export function mergeCodexToml(existingText: string, mcpUrl: string, uninstall = false): string {
  const lines = existingText ? existingText.replace(/\r\n/g, '\n').split('\n') : [];
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();

  const out: string[] = [];
  let inAssistwen = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^\[/.test(trimmed)) {
      inAssistwen = /^\[\s*mcp_servers\.assistwen(?:\.[^\]\s]+)?\s*\](?:\s*#.*)?$/.test(trimmed);
      if (inAssistwen) continue;
    } else if (inAssistwen) {
      continue;
    }
    out.push(line);
  }
  while (out.length > 0 && out[out.length - 1] === '') out.pop();

  if (!uninstall) {
    if (out.length > 0) out.push('');
    out.push('[mcp_servers.assistwen]', `url = ${JSON.stringify(mcpUrl)}`);
  }
  return out.length > 0 ? `${out.join('\n')}\n` : '';
}

function assertNoSymlink(filePath: string): void {
  const parent = path.dirname(filePath);
  for (const candidate of [parent, filePath]) {
    try {
      const stat = fs.lstatSync(candidate);
      if (stat.isSymbolicLink()) {
        throw new Error(`Refusing symlink target or parent: ${candidate}`);
      }
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && (err as { code?: unknown }).code === 'ENOENT') {
        continue;
      }
      throw err;
    }
  }
}

function atomicWriteSecretSafe(filePath: string, content: string): { readonly backupPath: string | null } {
  assertNoSymlink(filePath);
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  assertNoSymlink(filePath);

  let backupPath: string | null = null;
  if (fs.existsSync(filePath)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    backupPath = `${filePath}.${stamp}.bak`;
    fs.copyFileSync(filePath, backupPath);
    fs.chmodSync(backupPath, 0o600);
  }

  const tmpPath = `${filePath}.tmp.${crypto.randomBytes(6).toString('hex')}`;
  fs.writeFileSync(tmpPath, content, { flag: 'wx', mode: 0o600, encoding: 'utf8' });
  fs.chmodSync(tmpPath, 0o600);
  fs.renameSync(tmpPath, filePath);
  return { backupPath };
}

export function connectClient(client: string, mcpUrl: string, options: ClientOptions = {}): ConnectResult {
  const id = normalizeClient(client);
  const validUrl = validateMcpUrl(mcpUrl);
  const filePath = resolveClientPath(id, options);
  const existing = fs.existsSync(filePath) ? (assertNoSymlink(filePath), fs.readFileSync(filePath, 'utf8')) : '';
  const fmt = SPEC_BY_ID.get(id)!.entry.configFormat;
  const content =
    fmt === 'yaml'
      ? mergeGooseYaml(existing, validUrl, false)
      : fmt === 'toml'
        ? mergeCodexToml(existing, validUrl, false)
        : mergeJsonConfig(existing, id, validUrl, false);

  if (options.dryRun) {
    return { ok: true, dryRun: true, client: id, path: filePath, mcpUrl: validUrl, content };
  }
  const { backupPath } = atomicWriteSecretSafe(filePath, content);
  return { ok: true, dryRun: false, client: id, path: filePath, mcpUrl: validUrl, backupPath, content };
}

export function uninstallClient(client: string, options: ClientOptions = {}): UninstallResult {
  const id = normalizeClient(client);
  const primaryPath = resolveClientPath(id, options);
  const fmt = SPEC_BY_ID.get(id)!.entry.configFormat;
  const targets = [primaryPath];
  if (id === 'kilo' && !options.configPath) {
    const legacyKiloPath = path.join(path.dirname(primaryPath), 'kilo.json');
    if (legacyKiloPath !== primaryPath && fs.existsSync(legacyKiloPath)) {
      targets.push(legacyKiloPath);
    }
  }
  let changed = false;
  let resultPath = primaryPath;
  let lastBackup: string | null | undefined;
  let lastContent: string | undefined;
  for (const filePath of targets) {
    if (!fs.existsSync(filePath)) continue;
    assertNoSymlink(filePath);
    const existing = fs.readFileSync(filePath, 'utf8');
    const content =
      fmt === 'yaml'
        ? mergeGooseYaml(existing, '', true)
        : fmt === 'toml'
          ? mergeCodexToml(existing, '', true)
          : mergeJsonConfig(existing, id, '', true);
    if (existing !== content) {
      if (!changed) {
        resultPath = filePath;
        lastContent = content;
      }
      changed = true;
      if (!options.dryRun) {
        const { backupPath } = atomicWriteSecretSafe(filePath, content);
        if (lastBackup === undefined) {
          lastBackup = backupPath;
        }
      }
    } else if (lastContent === undefined) {
      lastContent = content;
    }
  }
  if (options.dryRun) {
    return { ok: true, dryRun: true, client: id, path: resultPath, changed, ...(lastContent !== undefined ? { content: lastContent } : {}) };
  }
  return {
    ok: true,
    dryRun: false,
    client: id,
    path: resultPath,
    changed,
    ...(lastBackup !== undefined ? { backupPath: lastBackup } : {}),
    ...(lastContent !== undefined ? { content: lastContent } : {}),
  };
}

function parseArgs(argv: readonly string[]) {
  const opts = { clients: [] as string[], url: '', configPath: '', dryRun: false, uninstall: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? '';
    const next = argv[i + 1];
    if (a === '--client' && next) {
      opts.clients.push(next);
      i++;
    } else if (a === '--url' && next) {
      opts.url = next;
      i++;
    } else if (a === '--config' && next) {
      opts.configPath = next;
      i++;
    } else if (a === '--dry-run') {
      opts.dryRun = true;
    } else if (a === '--uninstall') {
      opts.uninstall = true;
    }
  }
  return opts;
}

const isMain =
  Boolean(process.argv[1]) &&
  (() => {
    try {
      return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1]!)).href;
    } catch {
      return false;
    }
  })();

if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  const rawTargets = opts.clients.length ? opts.clients : [ALLOWED_CLIENTS[0]!];
  const targets = rawTargets.includes('all') ? [...ALLOWED_CLIENTS] : rawTargets;
  const results = targets.map((c) =>
    opts.uninstall
      ? uninstallClient(c, { ...(opts.configPath ? { configPath: opts.configPath } : {}), dryRun: opts.dryRun })
      : connectClient(c, opts.url, { ...(opts.configPath ? { configPath: opts.configPath } : {}), dryRun: opts.dryRun }),
  );
  const sanitized = results.map((r) => ({
    ok: r.ok,
    dryRun: r.dryRun,
    client: r.client,
    path: r.path,
    ...('mcpUrl' in r ? { mcpUrl: r.mcpUrl } : {}),
    ...('changed' in r ? { changed: r.changed } : {}),
    ...(r.backupPath !== undefined ? { backupPath: r.backupPath } : {}),
  }));
  process.stdout.write(`${JSON.stringify(sanitized, null, 2)}\n`);
}
