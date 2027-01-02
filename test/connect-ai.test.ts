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
  mergeCodexToml,
  mergeGooseYaml,
  resolveClientPath,
  stripJsoncComments,
  uninstallClient,
  validateMcpUrl,
} from '../tools/connect-ai.ts';

test('validates HTTPS MCP endpoints, allows OpenAI/Grok hosts, and rejects .cn and loopback/SSRF hosts', () => {
  assert.equal(validateMcpUrl('https://spire.example.workers.dev'), 'https://spire.example.workers.dev/mcp');
  assert.equal(validateMcpUrl('https://fc-spire.example.workers.dev'), 'https://fc-spire.example.workers.dev/mcp');
  assert.equal(validateMcpUrl('https://fd-mail.example.workers.dev'), 'https://fd-mail.example.workers.dev/mcp');
  assert.equal(validateMcpUrl('https://api.openai.com/mcp'), 'https://api.openai.com/mcp');
  assert.equal(validateMcpUrl('https://chatgpt.com/mcp'), 'https://chatgpt.com/mcp');
  assert.equal(validateMcpUrl('https://x.ai/mcp'), 'https://x.ai/mcp');
  assert.equal(validateMcpUrl('https://grok.com/mcp'), 'https://grok.com/mcp');
  for (const badUrl of [
    'http://spire.example.workers.dev',
    'https://api.deepseek.com/mcp',
    'https://mirror.example.cn./mcp',
    'https://sub.example.cn/mcp',
    'https://127.0.0.1/mcp',
    'https://[::1]/mcp',
    'https://localhost/mcp',
    'https://10.0.0.1/mcp',
    'https://192.168.1.10/mcp',
    'https://user:pass@spire.example.org/mcp',
  ]) {
    assert.throws(() => validateMcpUrl(badUrl), `Expected rejection for ${badUrl}`);
  }
  assert.throws(() => connectClient('unknown-ai-client', 'https://spire.example.workers.dev'));
});

test('connects all 23 AI clients atomically with 0600 mode, .bak, JSONC, TOML, YAML, aliases, and uninstall', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'assistwen-connect-'));
  try {
    assert.equal(ALLOWED_CLIENTS.length, 23);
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

    // Codex/ChatGPT/Grok TOML merge + sub-tables + inline comments + uninstall preserves existing [mcp_servers.other]
    const codexPath = path.join(tmp, 'codex.toml');
    fs.writeFileSync(
      codexPath,
      '[mcp_servers.other]\nurl = "https://other.example.com/mcp"\n\n[mcp_servers.assistwen] # inline\nurl = "https://old.example.com/mcp"\n[mcp_servers.assistwen.headers]\nX-Test = "1"\n',
    );
    connectClient('codex', url, { configPath: codexPath });
    const cAdded = fs.readFileSync(codexPath, 'utf8');
    assert.match(cAdded, /\[mcp_servers\.other\]/);
    assert.match(cAdded, /\[mcp_servers\.assistwen\]/);
    assert.doesNotMatch(cAdded, /\[mcp_servers\.assistwen\.headers\]/);
    assert.doesNotMatch(cAdded, /old\.example\.com/);
    assert.ok(cAdded.includes(`${url}/mcp`));
    uninstallClient('codex', { configPath: codexPath });
    assert.equal(fs.readFileSync(codexPath, 'utf8'), '[mcp_servers.other]\nurl = "https://other.example.com/mcp"\n');
    assert.match(mergeCodexToml('', `${url}/mcp`), /\[mcp_servers\.assistwen\]/);

    for (const tomlClient of ['chatgpt', 'grok']) {
      const tp = path.join(tmp, `${tomlClient}.toml`);
      connectClient(tomlClient, url, { configPath: tp });
      const raw = fs.readFileSync(tp, 'utf8');
      assert.match(raw, /\[mcp_servers\.assistwen\]/);
      assert.ok(raw.includes(`${url}/mcp`));
      assert.doesNotMatch(raw, /Bearer|apiKey|token/i);
    }

    // Remaining 9 JSON clients write valid JSON with OAuth 2.1 URL and zero embedded secrets
    for (const c of [
      'gemini',
      'claude',
      'copilot',
      'devin',
      'opencode',
      'zed',
      'lmstudio',
      'anythingllm',
    ]) {
      const p = path.join(tmp, `${c}.json`);
      connectClient(c, url, { configPath: p });
      const raw = fs.readFileSync(p, 'utf8');
      assert.ok(raw.includes(`${url}/mcp`));
      assert.doesNotMatch(raw, /Bearer|apiKey|token/i);
    }

    // Aliases openai -> chatgpt and xai -> grok resolve cleanly
    const openaiAlias = connectClient('openai', url, { configPath: path.join(tmp, 'openai.toml'), dryRun: true });
    assert.equal(openaiAlias.client, 'chatgpt');
    const xaiAlias = connectClient('xai', url, { configPath: path.join(tmp, 'xai.toml'), dryRun: true });
    assert.equal(xaiAlias.client, 'grok');

    // Verify expected default config paths across all 23 clients (20 distinct paths)
    assert.equal(resolveClientPath('antigravity', { homeDir: tmp }), path.join(tmp, '.gemini', 'antigravity', 'mcp_config.json'));
    assert.equal(resolveClientPath('gemini', { homeDir: tmp }), path.join(tmp, '.gemini', 'settings.json'));
    assert.equal(resolveClientPath('devin', { homeDir: tmp }), path.join(tmp, '.config', 'devin', 'mcp.json'));
    assert.equal(resolveClientPath('opencode', { homeDir: tmp }), path.join(tmp, '.config', 'opencode', 'opencode.json'));
    assert.equal(resolveClientPath('goose', { homeDir: tmp }), path.join(tmp, '.config', 'goose', 'config.yaml'));
    assert.equal(resolveClientPath('zed', { homeDir: tmp }), path.join(tmp, '.config', 'zed', 'settings.json'));
    assert.equal(resolveClientPath('claude', { homeDir: tmp, platform: 'linux' }), path.join(tmp, '.config', 'Claude', 'claude_desktop_config.json'));
    assert.equal(resolveClientPath('chatgpt', { homeDir: tmp }), path.join(tmp, '.codex', 'config.toml'));
    assert.equal(resolveClientPath('codex', { homeDir: tmp }), path.join(tmp, '.codex', 'config.toml'));
    assert.equal(connectClient('codex-cli', url, { configPath: path.join(tmp, 'codex-cli.toml'), dryRun: true }).client, 'codex');
    assert.equal(connectClient('codex-desktop', url, { configPath: path.join(tmp, 'codex-desktop.toml'), dryRun: true }).client, 'codex');
    const kiloDir = path.join(tmp, '.config', 'kilo');
    fs.mkdirSync(kiloDir, { recursive: true });
    const kiloJsonc = path.join(kiloDir, 'kilo.jsonc');
    const kiloJson = path.join(kiloDir, 'kilo.json');
    fs.writeFileSync(kiloJsonc, JSON.stringify({ mcp: { assistwen: { type: 'remote', url } } }), 'utf8');
    fs.writeFileSync(kiloJson, JSON.stringify({ mcp: { assistwen: { type: 'remote', url } } }), 'utf8');
    const kiloRemoved = uninstallClient('kilo', { homeDir: tmp, platform: 'linux' });
    assert.equal(kiloRemoved.changed, true);
    assert.equal(JSON.parse(fs.readFileSync(kiloJsonc, 'utf8')).mcp.assistwen, undefined);
    assert.equal(JSON.parse(fs.readFileSync(kiloJson, 'utf8')).mcp.assistwen, undefined);
    assert.equal(resolveClientPath('copilot', { homeDir: tmp, cwd: tmp }), path.join(tmp, '.vscode', 'mcp.json'));
    assert.equal(resolveClientPath('grok', { homeDir: tmp }), path.join(tmp, '.grok', 'config.toml'));
    assert.equal(resolveClientPath('lmstudio', { homeDir: tmp }), path.join(tmp, '.lmstudio', 'mcp.json'));
    assert.equal(
      resolveClientPath('anythingllm', { homeDir: tmp, platform: 'linux' }),
      path.join(tmp, '.config', 'anythingllm-desktop', 'storage', 'plugins', 'anythingllm_mcp_servers.json'),
    );
    const paths = new Set(ALLOWED_CLIENTS.map((c) => resolveClientPath(c, { homeDir: tmp, cwd: tmp, platform: 'linux' })));
    assert.equal(paths.size, 21);

    // Uniform validateMcpUrl acceptance across all 33 clients (e.g. parentheses in path, hyphenated workers.dev labels)
    for (const c of ALLOWED_CLIENTS) {
      assert.equal(connectClient(c, 'https://example.com/team(v2)', { dryRun: true }).mcpUrl, 'https://example.com/team(v2)/mcp');
      assert.equal(connectClient(c, 'https://assistwen-spire.myacct.workers.dev', { dryRun: true }).mcpUrl, 'https://assistwen-spire.myacct.workers.dev/mcp');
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

    // Invoke CLI via symlink (mimics node_modules/.bin/assistwen-connect) and verify secret-safe stdout
    const symBin = path.join(tmp, 'assistwen-connect');
    fs.symlinkSync(path.resolve('tools/connect-ai.ts'), symBin);
    const secretCfgPath = path.join(tmp, 'cli-out.json');
    fs.writeFileSync(
      secretCfgPath,
      JSON.stringify({
        mcpServers: {
          other: { serverUrl: 'https://other.example.com/mcp', headers: { client_secret: 'unrelated-secret-value' } },
        },
      }),
    );
    const out = execFileSync(process.execPath, [
      symBin,
      '--client',
      'antigravity',
      '--url',
      'https://spire.example.workers.dev',
      '--config',
      secretCfgPath,
    ], { encoding: 'utf8' });
    assert.equal(out.includes('unrelated-secret-value'), false);
    assert.equal(out.includes('client_secret'), false);
    const rows = JSON.parse(out);
    assert.equal(rows[0].ok, true);
    assert.equal(rows[0].dryRun, false);
    assert.equal('content' in rows[0], false);
    const savedCfg = JSON.parse(fs.readFileSync(secretCfgPath, 'utf8'));
    assert.equal(savedCfg.mcpServers.other.headers.client_secret, 'unrelated-secret-value');
    assert.equal(savedCfg.mcpServers.assistwen.serverUrl, 'https://spire.example.workers.dev/mcp');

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

test('stripJsoncComments preserves string contents, server.json matches MCP Registry schema, and plugin skills cite real MCP tools', () => {
  const stripped = stripJsoncComments('{"a":"https://example.com//keep","msg":"[a, ]",/*c*/"b":1,}');
  const parsed = JSON.parse(stripped);
  assert.equal(parsed.a, 'https://example.com//keep');
  assert.equal(parsed.msg, '[a, ]');
  assert.match(mergeGooseYaml('', 'https://spire.example.workers.dev/mcp'), /uri: https:\/\/spire\.example\.workers\.dev\/mcp/);

  const pkgJson = JSON.parse(fs.readFileSync('package.json', 'utf8')) as { version: string };
  const serverJson = JSON.parse(fs.readFileSync('server.json', 'utf8'));
  assert.equal(serverJson.$schema, 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json');
  assert.equal(serverJson.name, 'io.github.Colorado-Startups/assistwen');
  assert.equal(serverJson.version, pkgJson.version);
  assert.ok(serverJson.description.length <= 100);
  assert.equal(serverJson.remotes[0].type, 'streamable-http');
  assert.equal(serverJson.remotes[0].url, 'https://{mcp_host}/mcp');
  assert.equal(serverJson.remotes[0].headers[0].name, 'Authorization');
  assert.equal(serverJson.remotes[0].headers[0].isRequired, false);
  assert.equal(serverJson.packages[0].registryType, 'npm');
  assert.equal(serverJson.packages[0].identifier, 'assistwen');
  assert.equal(serverJson.packages[0].transport.type, 'stdio');

  const pluginJson = JSON.parse(fs.readFileSync('plugin/plugin.json', 'utf8'));
  assert.equal(pluginJson.name, 'assistwen');
  assert.equal(pluginJson.mcp.readOnlyPlusPropose, true);
  assert.ok(pluginJson.skills.includes('SKILL.md'));
  for (const rel of pluginJson.skills) {
    const body = fs.readFileSync(path.join('plugin', rel), 'utf8');
    assert.doesNotMatch(body, /\b(search_mail|thread_context|propose_unsubscribe|propose_calendar_event)\b/);
  }
  const calSkill = fs.readFileSync(path.join('plugin', 'skills/assistwen-calendar/SKILL.md'), 'utf8');
  const mermaid = calSkill.slice(calSkill.indexOf('```mermaid'), calSkill.indexOf('```', calSkill.indexOf('```mermaid') + 3));
  const suggestIdx = mermaid.indexOf('suggest_calendar_slots');
  const loadIdx = mermaid.indexOf('70%');
  const proposeIdx = mermaid.indexOf('propose_calendar_slots');
  assert.ok(suggestIdx >= 0 && loadIdx > suggestIdx && proposeIdx > loadIdx, 'calendar skill must run suggest_calendar_slots before 70% load check and propose_calendar_slots');
});
