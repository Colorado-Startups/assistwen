// SPDX-License-Identifier: Apache-2.0
// Verifies release version consistency (#66) and self-contained unpacked Worker tarball (#75).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

function parseSemver(v: string): [number, number, number] {
  const m = v.match(/^(\d+)\.(\d+)\.(\d+)$/);
  assert.ok(m, `Expected X.Y.Z semver, got ${v}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

test('all npm, MCP, plugin, template, and desktop-linux manifests agree on forward version > 2.0.0 (#66)', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
  const expected = pkg.version;
  const [maj, min, pat] = parseSemver(expected);
  assert.ok(
    maj > 2 || (maj === 2 && (min > 0 || pat > 0)),
    `Expected forward version > 2.0.0, got ${expected}`,
  );

  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8')) as {
    version: string;
    packages: Record<string, { version?: string }>;
  };
  assert.equal(lock.version, expected, 'package-lock.json root version');
  assert.equal(lock.packages['']?.version, expected, 'package-lock.json packages[""].version');

  const serverJson = JSON.parse(readFileSync('server.json', 'utf8')) as {
    version: string;
    packages: Array<{ version: string }>;
  };
  assert.equal(serverJson.version, expected, 'server.json version');
  assert.equal(serverJson.packages[0]?.version, expected, 'server.json packages[0].version');

  const pluginJson = JSON.parse(readFileSync('plugin/plugin.json', 'utf8')) as { version: string };
  assert.equal(pluginJson.version, expected, 'plugin/plugin.json version');

  const skillMd = readFileSync('plugin/SKILL.md', 'utf8');
  assert.match(skillMd, new RegExp(`^\\s*version:\\s*"${expected.replace(/\./g, '\\.')}"`, 'm'), 'plugin/SKILL.md version');

  const productLock = JSON.parse(readFileSync('templates/buyer-vault/product.lock', 'utf8')) as { version: string };
  assert.equal(productLock.version, expected, 'templates/buyer-vault/product.lock version');

  const bumpYml = readFileSync('templates/buyer-vault/.github/workflows/bump.yml', 'utf8');
  assert.ok(bumpYml.includes(`'${expected}'`), 'bump.yml fallback version');

  const mcpServer = readFileSync('src/mcp/server.ts', 'utf8');
  assert.ok(mcpServer.includes(`version: '${expected}'`), 'src/mcp/server.ts version');

  const workerMcp = readFileSync('worker/src/mcp.ts', 'utf8');
  assert.ok(workerMcp.includes(`version: '${expected}'`), 'worker/src/mcp.ts version');

  const cargoToml = readFileSync('desktop-linux/src-tauri/Cargo.toml', 'utf8');
  assert.match(cargoToml, new RegExp(`^version = "${expected.replace(/\./g, '\\.')}"$`, 'm'), 'Cargo.toml version');

  const cargoLock = readFileSync('desktop-linux/src-tauri/Cargo.lock', 'utf8');
  assert.ok(
    cargoLock.includes(`name = "assistwen-desktop"\nversion = "${expected}"`),
    'Cargo.lock assistwen-desktop version',
  );

  const tauriConf = JSON.parse(readFileSync('desktop-linux/src-tauri/tauri.conf.json', 'utf8')) as { version: string };
  assert.equal(tauriConf.version, expected, 'tauri.conf.json version');
});

test('unpacked npm tarball contains root src/ required by Worker and typechecks isolated from checkout (#75)', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string; files: string[] };
  assert.ok(pkg.files.includes('src/'), 'package.json files must include src/');

  const tmp = mkdtempSync(join(tmpdir(), 'assistwen-pack-test-'));
  try {
    execFileSync(
      'npm',
      ['pack', '--ignore-scripts', '--pack-destination', tmp],
      { stdio: 'pipe' },
    );
    const tarball = readdirSync(tmp).find((f) => f.endsWith('.tgz'));
    assert.ok(tarball, 'npm pack produced no tarball filename');
    execFileSync('tar', ['-xzf', join(tmp, tarball), '-C', tmp]);

    const pkgDir = join(tmp, 'package');
    const unpackedPkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')) as { version: string };
    assert.equal(unpackedPkg.version, pkg.version);

    const requiredFiles = [
      'worker/src/index.ts',
      'worker/src/do.ts',
      'worker/src/mcp.ts',
      'worker/src/auth.ts',
      'worker/wrangler.example.jsonc',
      'src/store/sql.ts',
      'src/store/messages.ts',
      'src/store/schema-statements.ts',
      'src/calendar/chrono.ts',
      'src/attachments/scrolls.ts',
      'src/game/assistwen-model.ts',
      'src/providers/google.ts',
      'src/providers/microsoft.ts',
      'src/providers/pkce.ts',
      'src/classify/headers.ts',
      'src/classify/sender.ts',
      'LICENSE',
      'README.md',
    ];
    for (const rel of requiredFiles) {
      assert.equal(existsSync(join(pkgDir, rel)), true, `Missing from tarball: ${rel}`);
    }
    // ci / short runs tests before npm run build; require compiled CLI bin when dist/ exists in checkout.
    if (existsSync('dist/bin/assistwen-mcp.js')) {
      assert.equal(existsSync(join(pkgDir, 'dist/bin/assistwen-mcp.js')), true, 'Missing dist/bin/assistwen-mcp.js in tarball');
    }

    // Typecheck unpacked Worker using only unpacked files + external node_modules (zero repo checkout files).
    const repoNodeModules = resolve('node_modules');
    symlinkSync(repoNodeModules, join(pkgDir, 'node_modules'), 'dir');
    const unpackedTsconfig = join(pkgDir, 'worker', 'tsconfig.unpacked.json');
    writeFileSync(
      unpackedTsconfig,
      JSON.stringify({
        compilerOptions: {
          target: 'ES2023',
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          lib: ['ES2023'],
          types: ['node'],
          strict: true,
          noUncheckedIndexedAccess: true,
          noImplicitOverride: true,
          erasableSyntaxOnly: true,
          verbatimModuleSyntax: true,
          skipLibCheck: true,
          resolveJsonModule: true,
          allowImportingTsExtensions: true,
          noEmit: true,
          rootDir: '..',
        },
        include: ['src/**/*.ts'],
      }),
    );
    const tscBin = resolve('node_modules/.bin/tsc');
    execFileSync(tscBin, ['-p', unpackedTsconfig, '--noEmit'], { cwd: pkgDir, stdio: 'pipe' });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
