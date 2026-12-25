// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('root .npmrc disables lifecycle scripts via ignore-scripts=true', () => {
  const npmrcPath = path.resolve('.npmrc');
  assert.equal(fs.existsSync(npmrcPath), true, 'root .npmrc must exist');
  const activeLines = fs
    .readFileSync(npmrcPath, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#') && !line.startsWith(';'));
  assert.equal(activeLines.includes('ignore-scripts=true'), true, 'root .npmrc must set ignore-scripts=true');
});

test('npm ci skips fixture lifecycle scripts when root .npmrc is present', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'assistwen-npmrc-'));
  try {
    const pkgJson = JSON.stringify(
      {
        name: 'npmrc-fixture',
        version: '1.0.0',
        private: true,
        scripts: {
          postinstall: `node -e "require('node:fs').writeFileSync('ran.txt','ran')"`,
        },
      },
      null,
      2,
    );
    const lockJson = JSON.stringify(
      {
        name: 'npmrc-fixture',
        version: '1.0.0',
        lockfileVersion: 3,
        requires: true,
        packages: {
          '': {
            name: 'npmrc-fixture',
            version: '1.0.0',
          },
        },
      },
      null,
      2,
    );

    const emptyUserNpmrc = path.join(tmp, 'empty-user.npmrc');
    const emptyGlobalNpmrc = path.join(tmp, 'empty-global.npmrc');
    fs.writeFileSync(emptyUserNpmrc, '', 'utf8');
    fs.writeFileSync(emptyGlobalNpmrc, '', 'utf8');

    const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      npm_config_cache: path.join(tmp, '.npm-cache'),
      npm_config_userconfig: emptyUserNpmrc,
      npm_config_globalconfig: emptyGlobalNpmrc,
    };
    delete childEnv['npm_config_ignore_scripts'];
    delete childEnv['NPM_CONFIG_IGNORE_SCRIPTS'];
    delete childEnv['NPM_CONFIG_USERCONFIG'];
    delete childEnv['NPM_CONFIG_GLOBALCONFIG'];

    const withoutDir = path.join(tmp, 'without-npmrc');
    fs.mkdirSync(withoutDir, { recursive: true });
    fs.writeFileSync(path.join(withoutDir, 'package.json'), pkgJson, 'utf8');
    fs.writeFileSync(path.join(withoutDir, 'package-lock.json'), lockJson, 'utf8');
    execFileSync(npmBin, ['ci', '--offline', '--no-audit', '--no-fund'], {
      cwd: withoutDir,
      env: childEnv,
      stdio: 'pipe',
    });
    assert.equal(fs.existsSync(path.join(withoutDir, 'ran.txt')), true, 'control fixture without .npmrc should run postinstall');

    const withDir = path.join(tmp, 'with-npmrc');
    fs.mkdirSync(withDir, { recursive: true });
    fs.writeFileSync(path.join(withDir, 'package.json'), pkgJson, 'utf8');
    fs.writeFileSync(path.join(withDir, 'package-lock.json'), lockJson, 'utf8');
    fs.copyFileSync(path.resolve('.npmrc'), path.join(withDir, '.npmrc'));
    execFileSync(npmBin, ['ci', '--offline', '--no-audit', '--no-fund'], {
      cwd: withDir,
      env: childEnv,
      stdio: 'pipe',
    });
    assert.equal(fs.existsSync(path.join(withDir, 'ran.txt')), false, 'fixture with root .npmrc must skip postinstall');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
