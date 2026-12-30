// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initBuyerVault } from '../bin/assistwen-setup.ts';

const EXPECTED_FILES = [
  '.github/workflows/bump.yml',
  '.gitignore',
  'README.md',
  'initiatives.md',
  'product.lock',
  'rules.json',
  'style.md',
];

test('initBuyerVault scaffolds all 7 buyer vault files safely and respects dryRun + idempotent skip', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'assistwen-vault-'));
  try {
    const vaultDir = path.join(tmp, 'my-vault');

    // Dry run writes nothing
    const dry = initBuyerVault(vaultDir, {
      dryRun: true,
      workerUrl: 'https://spire.example.workers.dev',
    });
    assert.equal(dry.ok, true);
    assert.equal(dry.dryRun, true);
    assert.equal(dry.mcpUrl, 'https://spire.example.workers.dev/mcp');
    assert.equal(fs.existsSync(vaultDir), false);
    assert.deepEqual(
      dry.files.map((f) => f.relativePath),
      EXPECTED_FILES,
    );
    assert.ok(dry.files.every((f) => f.status === 'would-create'));

    // Real run creates all files
    const created = initBuyerVault(vaultDir, {
      workerUrl: 'https://spire.example.workers.dev',
    });
    assert.equal(created.dryRun, false);
    assert.ok(created.files.every((f) => f.status === 'created'));
    for (const rel of EXPECTED_FILES) {
      assert.equal(fs.existsSync(path.join(vaultDir, rel)), true, `Missing ${rel}`);
    }

    // Validate product.lock and rules.json schemas
    const lock = JSON.parse(fs.readFileSync(path.join(vaultDir, 'product.lock'), 'utf8')) as {
      upstream: string;
      ref: string;
      version: string;
      sha: string;
    };
    const pkgJson = JSON.parse(fs.readFileSync('package.json', 'utf8')) as { version: string };
    assert.equal(lock.upstream, 'Colorado-Startups/assistwen');
    assert.equal(lock.ref, 'main');
    assert.equal(lock.version, pkgJson.version);
    assert.match(lock.sha, /^[0-9a-f]{40}$/);

    const rules = JSON.parse(fs.readFileSync(path.join(vaultDir, 'rules.json'), 'utf8')) as {
      own_addresses: string[];
      vip_domains: string[];
      standing_replies: unknown[];
      focus_hours: { max_calendar_load_percent: number };
    };
    assert.ok(Array.isArray(rules.own_addresses) && rules.own_addresses.length >= 1);
    assert.ok(Array.isArray(rules.vip_domains) && rules.vip_domains.length >= 1);
    assert.ok(Array.isArray(rules.standing_replies) && rules.standing_replies.length >= 1);
    assert.equal(rules.focus_hours.max_calendar_load_percent, 70);

    // Bump workflow pins actions/checkout by 40-hex commit SHA and uses dynamic default branch + safe push
    const bumpYml = fs.readFileSync(path.join(vaultDir, '.github/workflows/bump.yml'), 'utf8');
    assert.match(bumpYml, /uses:\s*actions\/checkout@[0-9a-f]{40}/);
    assert.match(bumpYml, /ref:\s*\$\{\{\s*github\.event\.repository\.default_branch\s*\|\|\s*github\.ref_name\s*\}\}/);
    assert.match(bumpYml, /DEFAULT_BRANCH:\s*\$\{\{\s*github\.event\.repository\.default_branch\s*\|\|\s*github\.ref_name\s*\}\}/);
    assert.match(bumpYml, /--base "\$\{DEFAULT_BRANCH\}"/);
    assert.match(bumpYml, /gh pr list --state open --limit 200 --json headRefName/);
    assert.match(bumpYml, /git ls-remote origin "refs\/heads\/\$\{BASE_BRANCH\}" "refs\/heads\/\$\{BASE_BRANCH\}-r\*"/);
    assert.doesNotMatch(bumpYml, /--force/);
    assert.match(bumpYml, /git push origin "HEAD:refs\/heads\/\$\{BRANCH\}"/);
    assert.match(bumpYml, /schedule:/);
    assert.match(bumpYml, /workflow_dispatch:/);

    // Re-running without force preserves existing customized files
    const customNote = '# Custom user initiatives\n';
    fs.writeFileSync(path.join(vaultDir, 'initiatives.md'), customNote, 'utf8');
    const rerun = initBuyerVault(vaultDir);
    assert.ok(rerun.files.every((f) => f.status === 'skipped'));
    assert.equal(fs.readFileSync(path.join(vaultDir, 'initiatives.md'), 'utf8'), customNote);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('initBuyerVault refuses symlinked vault directories, symlinked parents, and symlinked target files', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'assistwen-vault-sym-'));
  try {
    const realDir = path.join(tmp, 'real');
    fs.mkdirSync(realDir, { recursive: true });

    // 1. Symlinked vault root
    const symVault = path.join(tmp, 'sym-vault');
    fs.symlinkSync(realDir, symVault);
    assert.throws(() => initBuyerVault(symVault), /Refusing symlink/);

    // 2. Symlinked parent directory (direct child and nested nonexistent target)
    const nestedUnderSym = path.join(symVault, 'child-vault');
    assert.throws(() => initBuyerVault(nestedUnderSym), /Refusing symlink/);
    const deepNestedUnderSym = path.join(symVault, 'nested', 'vault');
    assert.throws(() => initBuyerVault(deepNestedUnderSym), /Refusing symlink/);

    // 3. Symlinked subdir inside target vault
    const partialVault = path.join(tmp, 'partial-vault');
    fs.mkdirSync(partialVault, { recursive: true });
    const outsideDir = path.join(tmp, 'outside');
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.symlinkSync(outsideDir, path.join(partialVault, '.github'));
    assert.throws(() => initBuyerVault(partialVault), /Refusing symlink/);

    // 4. Symlinked target file inside vault
    const fileSymVault = path.join(tmp, 'file-sym-vault');
    fs.mkdirSync(fileSymVault, { recursive: true });
    const outsideFile = path.join(tmp, 'outside.md');
    fs.writeFileSync(outsideFile, 'secret', 'utf8');
    fs.symlinkSync(outsideFile, path.join(fileSymVault, 'style.md'));
    assert.throws(() => initBuyerVault(fileSymVault), /Refusing symlink/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('scaffolded buyer vault contains zero secrets, zero real emails, and zero em dashes', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'assistwen-vault-sec-'));
  try {
    const vaultDir = path.join(tmp, 'clean-vault');
    initBuyerVault(vaultDir, { workerUrl: 'https://spire.example.workers.dev' });

    const emailRe = /[A-Za-z0-9._%+-]+@(?!([A-Za-z0-9-]+\.)*example\.(com|net|org)\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gi;
    const secretRe = /(sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|BEGIN [A-Z ]*PRIVATE KEY|Bearer\s+[A-Za-z0-9._-]{12,})/;

    for (const rel of EXPECTED_FILES) {
      const content = fs.readFileSync(path.join(vaultDir, rel), 'utf8');
      const nonExampleEmails = (content.match(emailRe) ?? []).filter(
        (addr) => !addr.endsWith('@users.noreply.github.com'),
      );
      assert.deepEqual(nonExampleEmails, [], `${rel} contained non-example email`);
      assert.doesNotMatch(content, secretRe, `${rel} contained secret-like string`);
      assert.equal(content.includes('\u2014'), false, `${rel} contained em dash`);
      assert.equal(content.includes(' \u2013 '), false, `${rel} contained spaced en dash`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('CLI supports --vault-dir, --worker-url, --dry-run and prints wrangler deploy + assistwen-connect steps', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'assistwen-cli-'));
  try {
    const vaultDir = path.join(tmp, 'cli-vault');
    const cliPath = path.resolve('bin/assistwen-setup.ts');

    const dryOut = execFileSync(
      process.execPath,
      [cliPath, '--vault-dir', vaultDir, '--worker-url', 'https://spire.example.workers.dev', '--dry-run'],
      { encoding: 'utf8' },
    );
    assert.match(dryOut, /dry-run/);
    assert.match(dryOut, /\(cd .* && git init && git add \. && git commit -s -m "chore: initialize Assistwen buyer vault"\)/);
    assert.match(dryOut, /git clone https:\/\/github\.com\/Colorado-Startups\/assistwen\.git && cd assistwen/);
    assert.match(dryOut, /wrangler deploy/);
    assert.match(dryOut, /assistwen-connect --client all --url https:\/\/spire\.example\.workers\.dev\/mcp/);
    assert.equal(fs.existsSync(vaultDir), false);

    // Invoking through symlinked entrypoint also runs main()
    const binSym = path.join(tmp, 'assistwen-setup-link.ts');
    fs.symlinkSync(cliPath, binSym);
    const realOut = execFileSync(
      process.execPath,
      [binSym, `--vault-dir=${vaultDir}`, '--worker-url=https://spire.example.workers.dev'],
      { encoding: 'utf8' },
    );
    assert.match(realOut, /\[created\] product\.lock/);
    assert.match(realOut, /wrangler deploy/);
    assert.match(realOut, /assistwen-connect/);
    assert.equal(fs.existsSync(path.join(vaultDir, 'product.lock')), true);

    // Invalid worker URL fails cleanly
    assert.throws(() =>
      execFileSync(process.execPath, [cliPath, '--vault-dir', vaultDir, '--worker-url', 'http://localhost:8787'], {
        stdio: 'pipe',
      }),
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('npm pack tarball includes templates/buyer-vault/gitignore and initBuyerVault maps it to .gitignore', () => {
  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const packOut = execFileSync(npmBin, ['pack', '--dry-run', '--ignore-scripts', '--json'], {
    encoding: 'utf8',
  });
  type PackEntry = { files?: Array<{ path: string }> };
  const parsed = JSON.parse(packOut) as PackEntry[] | Record<string, PackEntry>;
  const firstEntry = Array.isArray(parsed) ? parsed[0] : Object.values(parsed)[0];
  const packedPaths = new Set((firstEntry?.files ?? []).map((f) => f.path));
  assert.equal(packedPaths.has('templates/buyer-vault/gitignore'), true);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'assistwen-pack-vault-'));
  try {
    const vaultDir = path.join(tmp, 'vault');
    const result = initBuyerVault(vaultDir);
    assert.equal(result.files.length, 7);
    assert.deepEqual(
      result.files.map((f) => f.relativePath),
      EXPECTED_FILES,
    );
    assert.equal(fs.existsSync(path.join(vaultDir, '.gitignore')), true);
    assert.equal(fs.existsSync(path.join(vaultDir, 'gitignore')), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
