// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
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
} from '../tools/connect-ai.mjs';

test('validates HTTPS MCP endpoints and rejects disallowed providers or hosts', () => {
  assert.equal(validateMcpUrl('https://spire.example.workers.dev'), 'https://spire.example.workers.dev/mcp');
  assert.throws(() => validateMcpUrl('http://spire.example.workers.dev'));
  assert.throws(() => validateMcpUrl('https://api.openai.com/mcp'));
  assert.throws(() => validateMcpUrl('https://mirror.example.cn/mcp'));
  for (const bad of ['openai', 'chatgpt', 'grok', 'xai']) {
    assert.throws(() => connectClient(bad, 'https://spire.example.workers.dev'));
  }
});

test('connects all 8 allowed AI clients atomically with 0600 mode, .bak, JSONC, and uninstall', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mailadriel-connect-'));
  try {
    assert.equal(ALLOWED_CLIENTS.length, 8);
    const url = 'https://spire.example.workers.dev';

    // JSONC comment stripping + preserve existing servers + backup creation
    const antPath = path.join(tmp, 'antigravity.json');
    fs.writeFileSync(antPath, '// JSONC comment\n{\n  "mcpServers": { "other": { "serverUrl": "https://other.example.com/mcp" } },\n}\n');
    const dry = connectClient('antigravity', url, { configPath: antPath, dryRun: true });
    assert.equal(dry.dryRun, true);
    assert.ok(fs.readFileSync(antPath, 'utf8').includes('// JSONC comment'));

    const res = connectClient('antigravity', url, { configPath: antPath });
    assert.ok(res.backupPath && fs.existsSync(res.backupPath));
    assert.equal(fs.statSync(antPath).mode & 0o777, 0o600);
    const parsed = JSON.parse(fs.readFileSync(antPath, 'utf8'));
    assert.equal(parsed.mcpServers.other.serverUrl, 'https://other.example.com/mcp');
    assert.equal(parsed.mcpServers.mailadriel.serverUrl, `${url}/mcp`);

    // Goose YAML merge + clean removal
    const goosePath = path.join(tmp, 'goose.yaml');
    fs.writeFileSync(goosePath, 'provider: google\nextensions:\n  fetch:\n    enabled: true\n');
    connectClient('goose', url, { configPath: goosePath });
    const gText = fs.readFileSync(goosePath, 'utf8');
    assert.match(gText, /mailadriel:/);
    assert.match(gText, /fetch:/);
    uninstallClient('goose', { configPath: goosePath });
    const gRemoved = fs.readFileSync(goosePath, 'utf8');
    assert.doesNotMatch(gRemoved, /mailadriel:/);
    assert.match(gRemoved, /fetch:/);

    // Remaining 6 clients write valid JSON with OAuth 2.1 URL and zero embedded secrets
    for (const c of ['gemini', 'opencode', 'devin', 'zed', 'claude', 'copilot']) {
      const p = path.join(tmp, `${c}.json`);
      connectClient(c, url, { configPath: p });
      const raw = fs.readFileSync(p, 'utf8');
      assert.ok(raw.includes(`${url}/mcp`));
      assert.doesNotMatch(raw, /Bearer|apiKey|token/i);
    }

    // Uninstall JSON removes only mailadriel
    uninstallClient('antigravity', { configPath: antPath });
    const afterUninstall = JSON.parse(fs.readFileSync(antPath, 'utf8'));
    assert.equal(afterUninstall.mcpServers.mailadriel, undefined);
    assert.equal(afterUninstall.mcpServers.other.serverUrl, 'https://other.example.com/mcp');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('refuses symlinked config target or symlinked parent directory', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mailadriel-sym-'));
  try {
    const target = path.join(tmp, 'real.json');
    fs.writeFileSync(target, '{}');
    const symFile = path.join(tmp, 'link.json');
    fs.symlinkSync(target, symFile);
    assert.throws(() => connectClient('antigravity', 'https://spire.example.workers.dev', { configPath: symFile }), /symlink/i);

    const symDir = path.join(tmp, 'symdir');
    fs.symlinkSync(tmp, symDir);
    assert.throws(() => connectClient('antigravity', 'https://spire.example.workers.dev', { configPath: path.join(symDir, 'cfg.json') }), /symlink/i);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('stripJsoncComments, mergeGooseYaml, and plugin bundle pass structural checks', () => {
  const stripped = stripJsoncComments('{"a":"https://example.com//keep",/*c*/"b":1,}');
  assert.equal(JSON.parse(stripped).a, 'https://example.com//keep');
  assert.match(mergeGooseYaml('', 'https://spire.example.workers.dev/mcp'), /uri: https:\/\/spire\.example\.workers\.dev\/mcp/);

  const pluginJson = JSON.parse(fs.readFileSync('plugin/plugin.json', 'utf8'));
  assert.equal(pluginJson.name, 'mailadriel');
  assert.equal(pluginJson.mcp.readOnlyPlusPropose, true);
  for (const rel of pluginJson.skills) {
    assert.equal(fs.existsSync(path.join('plugin', rel)), true, `Missing skill ${rel}`);
  }
});
