import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) sourceFiles(p, out);
    else if (p.endsWith('.ts') || p.endsWith('.sql') || p.endsWith('.md')) out.push(p);
  }
  return out;
}

const ALL_FILES = [...sourceFiles('src'), ...sourceFiles('bin'), ...sourceFiles('test'), ...sourceFiles('coaches'), 'README.md', 'AGENTS.md'];
const SRC = [...sourceFiles('src'), ...sourceFiles('bin')].map((f) => readFileSync(f, 'utf8')).join('\n');

test('no personal addresses outside @*.example.* appear anywhere in tracked files', () => {
  const emailRe = /[A-Za-z0-9._%+-]+@(?!([A-Za-z0-9-]+\.)*example\.(com|net|org)\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gi;
  for (const f of ALL_FILES) {
    const hits = readFileSync(f, 'utf8').match(emailRe) ?? [];
    assert.deepEqual(hits, [], `${f} holds a real email address`);
  }
});

test('no personal workspace paths or private names appear in open-source mailhub', () => {
  const banned = [/Projects\/(Sage|Coaches|Highest Self)/i, /email-ledger/i, /\bfoley\b/i];
  for (const f of ALL_FILES) {
    if (f === 'test/privacy.test.ts') continue;
    const txt = readFileSync(f, 'utf8');
    for (const re of banned) assert.doesNotMatch(txt, re, `${f} matched ${re}`);
  }
});

test('no SMTP client is present: Apple Mail handles composing', () => {
  assert.ok(!/nodemailer|createTransport|smtp\.mail\.me\.com/i.test(SRC));
});

test('nothing sends or unsubscribes through MCP', () => {
  const mcp = readFileSync('src/mcp/server.ts', 'utf8');
  const toolNames = [...mcp.matchAll(/registerTool\('([a-z_]+)'/g)].map((m) => m[1]);
  assert.ok(toolNames.length >= 8);
  for (const forbidden of ['send', 'unsubscribe', 'archive', 'move', 'delete']) {
    assert.ok(!toolNames.includes(forbidden), `'${forbidden}' must stay behind owner UI confirmation`);
  }
});

test('schema stores no HTML body and no attachment bytes', () => {
  const schema = readFileSync('src/store/schema.sql', 'utf8');
  assert.ok(!/html_body|body_html|attachment_data|attachment_bytes/i.test(schema));
  assert.ok(schema.includes('attachment_names'));
});

test('no delete path exists in the store', () => {
  const store = sourceFiles('src/store').map((f) => readFileSync(f, 'utf8')).join('\n');
  assert.ok(!/DELETE FROM messages/i.test(store));
});
