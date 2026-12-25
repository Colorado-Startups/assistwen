// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

interface FakePr {
  number: number;
  state: 'open' | 'closed';
  headRefName: string;
  base: string;
  title: string;
  body: string;
}

function extractBumpPrStepScript(yamlText: string): string {
  const stepHeader = '- name: Open pull request if product.lock changed';
  const startIdx = yamlText.indexOf(stepHeader);
  assert.notEqual(startIdx, -1, 'bump.yml must contain Open pull request step');
  const slice = yamlText.slice(startIdx);
  const match = /\n        run: \|\r?\n([\s\S]*?)$/.exec(slice);
  assert.ok(match?.[1], 'Open pull request step must have a run block');
  const lines = match[1].split(/\r?\n/);
  const dedented: string[] = [];
  for (const line of lines) {
    if (line.trim() === '') {
      dedented.push('');
      continue;
    }
    if (!line.startsWith('          ')) break;
    dedented.push(line.slice(10));
  }
  const script = dedented.join('\n').trim();
  assert.ok(script.length > 0, 'extracted bump script must be non-empty');
  return script;
}

function writeFakeGh(binDir: string, stateFile: string): void {
  const ghPath = path.join(binDir, 'gh');
  const code = `#!/usr/bin/env node
const fs = require('node:fs');
const stateFile = process.env.FAKE_GH_STATE;
const prs = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : [];
const args = process.argv.slice(2);

if (args[0] === 'pr' && args[1] === 'list') {
  const openOnly = args.includes('open');
  const filtered = openOnly ? prs.filter((p) => p.state === 'open') : prs;
  process.stdout.write(JSON.stringify(filtered.map((p) => ({ headRefName: p.headRefName }))));
  process.exit(0);
}

if (args[0] === 'pr' && args[1] === 'create') {
  const readFlag = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : '';
  };
  const next = {
    number: prs.length + 1,
    state: 'open',
    base: readFlag('--base'),
    title: readFlag('--title'),
    body: readFlag('--body'),
    headRefName: readFlag('--head'),
  };
  prs.push(next);
  fs.writeFileSync(stateFile, JSON.stringify(prs, null, 2));
  process.stdout.write(\`https://example.com/pr/\${next.number}\\n\`);
  process.exit(0);
}

process.stderr.write(\`Unexpected fake gh args: \${args.join(' ')}\\n\`);
process.exit(1);
`;
  fs.writeFileSync(ghPath, code, { encoding: 'utf8', mode: 0o755 });
  fs.writeFileSync(stateFile, '[]', 'utf8');
}

test('buyer-vault bump workflow preserves retained branches with maintainer commits and prevents open-PR duplicates', () => {
  const bumpYml = fs.readFileSync(path.resolve('templates/buyer-vault/.github/workflows/bump.yml'), 'utf8');
  assert.doesNotMatch(bumpYml, /--force/);
  const script = extractBumpPrStepScript(bumpYml);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'assistwen-bump-test-'));
  try {
    const bareRemote = path.join(tmp, 'remote.git');
    const seedClone = path.join(tmp, 'seed');
    const binDir = path.join(tmp, 'bin');
    const stateFile = path.join(tmp, 'prs.json');
    fs.mkdirSync(binDir, { recursive: true });
    writeFakeGh(binDir, stateFile);

    const nextSha = '1111111111111111111111111111111111111111';
    const shortSha = nextSha.slice(0, 7);
    const nextVersion = '1.2.0';
    const baseBranch = `chore/bump-assistwen-${shortSha}`;
    const envFor = (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
      ...process.env,
      PATH: `${binDir}${path.delimiter}${process.env['PATH'] ?? ''}`,
      FAKE_GH_STATE: stateFile,
      DEFAULT_BRANCH: 'main',
      NEXT_SHA: nextSha,
      SHORT_SHA: shortSha,
      NEXT_VERSION: nextVersion,
      ...extra,
    });

    const git = (cwd: string, args: string[]): string =>
      execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

    const makeFreshClone = (name: string): string => {
      const dir = path.join(tmp, name);
      execFileSync('git', ['clone', '--branch', 'main', bareRemote, dir], { stdio: 'pipe' });
      fs.writeFileSync(
        path.join(dir, 'product.lock'),
        `${JSON.stringify({ schema_version: 1, upstream: 'Colorado-Startups/assistwen', ref: 'main', version: nextVersion, sha: nextSha }, null, 2)}\n`,
        'utf8',
      );
      return dir;
    };

    const runStep = (cwd: string): string =>
      execFileSync('bash', ['-eo', 'pipefail', '-c', script], { cwd, env: envFor(), encoding: 'utf8' });

    const readPrs = (): FakePr[] => JSON.parse(fs.readFileSync(stateFile, 'utf8')) as FakePr[];

    // Initialize disposable bare remote and baseline main commit.
    execFileSync('git', ['init', '--bare', '-b', 'main', bareRemote], { stdio: 'pipe' });
    execFileSync('git', ['clone', bareRemote, seedClone], { stdio: 'pipe' });
    git(seedClone, ['config', 'user.name', 'Test User']);
    git(seedClone, ['config', 'user.email', 'test@example.com']);
    fs.writeFileSync(
      path.join(seedClone, 'product.lock'),
      `${JSON.stringify({ schema_version: 1, upstream: 'Colorado-Startups/assistwen', ref: 'main', version: '1.1.0', sha: '0'.repeat(40) }, null, 2)}\n`,
      'utf8',
    );
    fs.writeFileSync(path.join(seedClone, 'style.md'), '# Initial style\n', 'utf8');
    git(seedClone, ['add', '.']);
    git(seedClone, ['commit', '-s', '-m', 'chore: initial vault']);
    git(seedClone, ['push', '-u', 'origin', 'main']);

    // 1. First-run bump creates base branch and opens PR #1.
    const run1 = makeFreshClone('run1');
    runStep(run1);
    const prs1 = readPrs();
    assert.equal(prs1.length, 1);
    assert.equal(prs1[0]?.headRefName, baseBranch);
    assert.equal(prs1[0]?.state, 'open');
    const initialBumpSha = git(bareRemote, ['rev-parse', `refs/heads/${baseBranch}`]);
    assert.match(initialBumpSha, /^[0-9a-f]{40}$/);

    // 2. Open-PR duplicate prevention skips pushing when base PR is open.
    const run2 = makeFreshClone('run2');
    const out2 = runStep(run2);
    assert.match(out2, /Open PR already exists/);
    assert.equal(readPrs().length, 1);
    assert.equal(git(bareRemote, ['rev-parse', `refs/heads/${baseBranch}`]), initialBumpSha);

    // 3. Retained branch with maintainer commit + closed PR preserves maintainer commit and opens -r2.
    const maintClone = path.join(tmp, 'maint');
    execFileSync('git', ['clone', '--branch', baseBranch, bareRemote, maintClone], { stdio: 'pipe' });
    git(maintClone, ['config', 'user.name', 'Maintainer']);
    git(maintClone, ['config', 'user.email', 'maintainer@example.com']);
    fs.writeFileSync(path.join(maintClone, 'style.md'), '# Maintainer custom edits\n', 'utf8');
    git(maintClone, ['add', 'style.md']);
    git(maintClone, ['commit', '-s', '-m', 'docs: keep maintainer edit on deferred bump branch']);
    git(maintClone, ['push', 'origin', baseBranch]);
    const maintainerSha = git(bareRemote, ['rev-parse', `refs/heads/${baseBranch}`]);
    assert.notEqual(maintainerSha, initialBumpSha);

    // Mark PR #1 closed/deferred.
    const closedPrs = readPrs();
    closedPrs[0]!.state = 'closed';
    fs.writeFileSync(stateFile, JSON.stringify(closedPrs, null, 2));

    const run3 = makeFreshClone('run3');
    runStep(run3);

    // Retained branch MUST still point to maintainerSha with intact edits.
    assert.equal(git(bareRemote, ['rev-parse', `refs/heads/${baseBranch}`]), maintainerSha);
    assert.equal(git(bareRemote, ['show', `${maintainerSha}:style.md`]), '# Maintainer custom edits');

    // Fresh -r2 proposal branch and PR #2 created with bumped lock.
    const r2Branch = `${baseBranch}-r2`;
    const prs3 = readPrs();
    assert.equal(prs3.length, 2);
    assert.equal(prs3[1]?.headRefName, r2Branch);
    assert.equal(prs3[1]?.state, 'open');
    const r2Lock = JSON.parse(git(bareRemote, ['show', `refs/heads/${r2Branch}:product.lock`])) as { sha: string; version: string };
    assert.equal(r2Lock.sha, nextSha);
    assert.equal(r2Lock.version, nextVersion);

    // 4. Open-PR duplicate prevention also recognizes open -r2 PR and skips creating -r3.
    const run4 = makeFreshClone('run4');
    const out4 = runStep(run4);
    assert.match(out4, /Open PR already exists/);
    assert.equal(readPrs().length, 2);
    const refs = git(bareRemote, ['for-each-ref', '--format=%(refname)', 'refs/heads/']).split('\n');
    assert.equal(refs.includes(`refs/heads/${baseBranch}-r3`), false);

    // 5. Unrelated open PRs sharing prefix (${baseBranch}-revert, ${baseBranch}-r2-notes) do NOT dedupe a closed -r2,
    // and closing -r2 advances to -r3 while leaving both retained base and -r2 branches intact.
    const r2Sha = git(bareRemote, ['rev-parse', `refs/heads/${r2Branch}`]);
    const state5 = readPrs();
    state5[1]!.state = 'closed';
    state5.push(
      { number: 3, state: 'open', headRefName: `${baseBranch}-revert`, base: 'main', title: 'Revert', body: '' },
      { number: 4, state: 'open', headRefName: `${baseBranch}-r2-notes`, base: 'main', title: 'Notes', body: '' },
    );
    fs.writeFileSync(stateFile, JSON.stringify(state5, null, 2));

    const run5 = makeFreshClone('run5');
    runStep(run5);
    const prs5 = readPrs();
    assert.equal(prs5.length, 5);
    const r3Branch = `${baseBranch}-r3`;
    assert.equal(prs5[4]?.headRefName, r3Branch);
    assert.equal(prs5[4]?.state, 'open');
    assert.equal(git(bareRemote, ['rev-parse', `refs/heads/${baseBranch}`]), maintainerSha);
    assert.equal(git(bareRemote, ['rev-parse', `refs/heads/${r2Branch}`]), r2Sha);
    const r3Lock = JSON.parse(git(bareRemote, ['show', `refs/heads/${r3Branch}:product.lock`])) as { sha: string; version: string };
    assert.equal(r3Lock.sha, nextSha);
    assert.equal(r3Lock.version, nextVersion);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
