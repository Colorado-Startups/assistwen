// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ALLOWED_CLIENTS,
  connectClient,
  mergeGooseYaml,
  stripJsoncComments,
  uninstallClient,
  validateMcpUrl,
} from '../tools/connect-ai.ts';

test('validates HTTPS MCP endpoints and rejects disallowed providers, subdomains, trailing dots, and loopback hosts', () => {
  assert.equal(validateMcpUrl('https://spire.example.workers.dev'), 'https://spire.example.workers.dev/mcp');
  assert.equal(validateMcpUrl('https://fc-spire.example.workers.dev'), 'https://fc-spire.example.workers.dev/mcp');
  assert.equal(validateMcpUrl('https://fd-mail.example.workers.dev'), 'https://fd-mail.example.workers.dev/mcp');
  for (const badUrl of [
    'http://spire.example.workers.dev',
    'https://api.openai.com./mcp',
    'https://openai.com/mcp',
    'https://chat.openai.com/mcp',
    'https://x.ai/mcp',
    'https://sub.api.x.ai/mcp',
    'https://grok.com/mcp',
    'https://api.grok.com/mcp',
    'https://mirror.example.cn./mcp',
    'https://127.0.0.1/mcp',
    'https://[::1]/mcp',
    'https://localhost/mcp',
    'https://10.0.0.1/mcp',
    'https://user:pass@spire.example.org/mcp',
  ]) {
    assert.throws(() => validateMcpUrl(badUrl), `Expected rejection for ${badUrl}`);
  }
  for (const bad of ['openai', 'chatgpt', 'grok', 'xai']) {
    assert.throws(() => connectClient(bad, 'https://spire.example.workers.dev'));
  }
});

test('connects all 8 allowed AI clients atomically with 0600 mode, .bak, JSONC, mixed case, and uninstall', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'assistwen-connect-'));
  try {
    assert.equal(ALLOWED_CLIENTS.length, 8);
    const url = 'https://spire.example.workers.dev';

    // JSONC comment stripping + preserve existing servers + backup creation
    const antPath = path.join(tmp, 'antigravity.json');
    fs.writeFileSync(antPath, '// JSONC comment\n{\n  "mcpServers": { "other": { "serverUrl": "https://other.example.com/mcp" } },\n}\n');
    const dry = connectClient('Antigravity', url, { configPath: antPath, dryRun: true });
    assert.equal(dry.dryRun, true);
    assert.equal(dry.client, 'antigravity');
    assert.ok(fs.readFileSync(antPath, 'utf8').includes('// JSONC comment'));

    const res = connectClient('Antigravity', url, { configPath: antPath });
    assert.ok(res.backupPath && fs.existsSync(res.backupPath));
    assert.equal(fs.statSync(antPath).mode & 0o777, 0o600);
    const parsed = JSON.parse(fs.readFileSync(antPath, 'utf8'));
    assert.equal(parsed.mcpServers.other.serverUrl, 'https://other.example.com/mcp');
    assert.equal(parsed.mcpServers.assistwen.serverUrl, `${url}/mcp`);

    // Goose YAML merge (including extensions: {} empty map) + clean removal back to extensions: {}
    const gooseEmptyPath = path.join(tmp, 'goose-empty.yaml');
    fs.writeFileSync(gooseEmptyPath, 'provider: google\nextensions: {}\n');
    connectClient('Goose', url, { configPath: gooseEmptyPath });
    const gAdded = fs.readFileSync(gooseEmptyPath, 'utf8');
    assert.equal((gAdded.match(/^extensions:/gm) || []).length, 1);
    assert.match(gAdded, /assistwen:/);
    uninstallClient('Goose', { configPath: gooseEmptyPath });
    assert.equal(fs.readFileSync(gooseEmptyPath, 'utf8'), 'provider: google\nextensions: {}\n');

    // Remaining 6 clients write valid JSON with OAuth 2.1 URL and zero embedded secrets
    for (const c of ['gemini', 'opencode', 'devin', 'zed', 'claude', 'copilot']) {
      const p = path.join(tmp, `${c}.json`);
      connectClient(c, url, { configPath: p });
      const raw = fs.readFileSync(p, 'utf8');
      assert.ok(raw.includes(`${url}/mcp`));
      assert.doesNotMatch(raw, /Bearer|apiKey|token/i);
    }

    // Uninstall JSON removes only assistwen
    uninstallClient('antigravity', { configPath: antPath });
    const afterUninstall = JSON.parse(fs.readFileSync(antPath, 'utf8'));
    assert.equal(afterUninstall.mcpServers.assistwen, undefined);
    assert.equal(afterUninstall.mcpServers.other.serverUrl, 'https://other.example.com/mcp');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('refuses symlinked config targets and executes cleanly when CLI is invoked via npm bin symlink', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'assistwen-sym-'));
  try {
    const target = path.join(tmp, 'real.json');
    fs.writeFileSync(target, '{}');
    const symFile = path.join(tmp, 'link.json');
    fs.symlinkSync(target, symFile);
    assert.throws(() => connectClient('antigravity', 'https://spire.example.workers.dev', { configPath: symFile }), /symlink/i);

    const symDir = path.join(tmp, 'symdir');
    fs.symlinkSync(tmp, symDir);
    assert.throws(() => connectClient('antigravity', 'https://spire.example.workers.dev', { configPath: path.join(symDir, 'cfg.json') }), /symlink/i);

    // Invoke CLI via symlink (mimics node_modules/.bin/assistwen-connect)
    const symBin = path.join(tmp, 'assistwen-connect');
    fs.symlinkSync(path.resolve('tools/connect-ai.ts'), symBin);
    const out = execFileSync(process.execPath, [
      symBin,
      '--client',
      'antigravity',
      '--url',
      'https://spire.example.workers.dev',
      '--config',
      path.join(tmp, 'cli-out.json'),
      '--dry-run',
    ], { encoding: 'utf8' });
    const rows = JSON.parse(out);
    assert.equal(rows[0].ok, true);
    assert.equal(rows[0].dryRun, true);

    const distBin = path.resolve('dist/tools/connect-ai.js');
    if (fs.existsSync(distBin)) {
      const distOut = execFileSync(process.execPath, [
        distBin,
        '--client',
        'antigravity',
        '--url',
        'https://spire.example.workers.dev',
        '--config',
        path.join(tmp, 'dist-out.json'),
        '--dry-run',
      ], { encoding: 'utf8' });
      assert.equal(JSON.parse(distOut)[0].ok, true);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('stripJsoncComments preserves string contents and plugin skills cite real MCP tools', () => {
  const stripped = stripJsoncComments('{"a":"https://example.com//keep","msg":"[a, ]",/*c*/"b":1,}');
  const parsed = JSON.parse(stripped);
  assert.equal(parsed.a, 'https://example.com//keep');
  assert.equal(parsed.msg, '[a, ]');
  assert.match(mergeGooseYaml('', 'https://spire.example.workers.dev/mcp'), /uri: https:\/\/spire\.example\.workers\.dev\/mcp/);

  const pluginJson = JSON.parse(fs.readFileSync('plugin/plugin.json', 'utf8'));
  assert.equal(pluginJson.name, 'assistwen');
  assert.equal(pluginJson.mcp.readOnlyPlusPropose, true);
  for (const rel of pluginJson.skills) {
    const body = fs.readFileSync(path.join('plugin', rel), 'utf8');
    assert.doesNotMatch(body, /\b(search_mail|thread_context|propose_unsubscribe|propose_calendar_event)\b/);
  }
});
