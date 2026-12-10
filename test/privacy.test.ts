import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const SCAN_DIRS = ['src', 'bin', 'test', 'coaches', 'docs', 'worker', 'game', 'tools', 'plugin'];
const TEXT_EXTS = ['.ts', '.mts', '.mjs', '.js', '.sql', '.md', '.html'];

function sourceFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) sourceFiles(p, out);
    else if (TEXT_EXTS.some((ext) => p.endsWith(ext))) out.push(p);
  }
  return out;
}

const ALL_FILES = [
  ...SCAN_DIRS.flatMap((d) => sourceFiles(d)),
  ...['README.md', 'AGENTS.md', 'SECURITY.md', 'CONTRIBUTING.md', 'CODE_OF_CONDUCT.md', 'SUPPORT.md', 'TRADEMARKS.md', 'THREAT-MODEL.md'].filter((f) => existsSync(f)),
];
const SRC = [...sourceFiles('src'), ...sourceFiles('bin'), ...sourceFiles('worker')].map((f) => readFileSync(f, 'utf8')).join('\n');

test('no personal addresses outside @*.example.* appear anywhere in tracked files', () => {
  const emailRe = /[A-Za-z0-9._%+-]+@(?!([A-Za-z0-9-]+\.)*example\.(com|net|org)\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gi;
  for (const f of ALL_FILES) {
    const hits = readFileSync(f, 'utf8').match(emailRe) ?? [];
    assert.deepEqual(hits, [], `${f} holds a real email address`);
  }
});

test('no personal workspace paths or private names appear in open-source mailadriel', () => {
  const banned = [/Projects\/(Sage|Coaches|Highest Self)/i, /email-ledger/i, /\bfoley\b/i];
  for (const f of ALL_FILES) {
    if (f === 'test/privacy.test.ts') continue;
    const txt = readFileSync(f, 'utf8');
    for (const re of banned) assert.doesNotMatch(txt, re, `${f} matched ${re}`);
  }
});

test('no SMTP client is present: Mailadriel never uses direct SMTP', () => {
  assert.ok(!/nodemailer|createTransport|smtp\.mail\.me\.com/i.test(SRC));
});

test('nothing mutates mail or calendar directly through MCP', () => {
  const mcpFiles = ['src/mcp/server.ts', ...sourceFiles('worker').filter((f) => f.includes('mcp'))];
  for (const file of mcpFiles) {
    const mcp = readFileSync(file, 'utf8');
    const toolNames = [...mcp.matchAll(/registerTool\('([a-z_]+)'/g)].map((m) => m[1]!).filter(Boolean);
    assert.ok(toolNames.length >= 8, `${file} should register at least 8 tools`);
    for (const name of toolNames) {
      assert.ok(
        !/^(send($|_email|_message|_mail|_reply)|unsubscribe|archive|move|delete|create_event|schedule_meeting)/.test(name),
        `'${name}' in ${file} must stay behind owner UI approval`,
      );
    }
  }
});

test('schema stores no HTML body and no attachment bytes', () => {
  const schemas = ['src/store/schema.sql', ...sourceFiles('worker').filter((f) => f.endsWith('.sql'))];
  for (const file of schemas) {
    const schema = readFileSync(file, 'utf8');
    assert.ok(!/html_body|body_html|attachment_data|attachment_bytes/i.test(schema), `${file} leaked HTML/blob column`);
  }
  assert.ok(readFileSync('src/store/schema.sql', 'utf8').includes('attachment_names'));
});

test('no delete path exists in the store', () => {
  const store = [...sourceFiles('src/store'), ...sourceFiles('worker')].map((f) => readFileSync(f, 'utf8')).join('\n');
  assert.ok(!/DELETE FROM messages/i.test(store));
});
