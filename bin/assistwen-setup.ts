#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// One-command $0 setup CLI for Linux and macOS OSS users: scaffolds a zero-secret buyer vault safely.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validateMcpUrl } from '../tools/connect-ai.ts';

export interface SetupOptions {
  readonly workerUrl?: string;
  readonly dryRun?: boolean;
  readonly force?: boolean;
  readonly templateDir?: string;
}

export interface SetupFileEntry {
  readonly relativePath: string;
  readonly targetPath: string;
  readonly status: 'created' | 'skipped' | 'would-create' | 'would-skip';
}

export interface SetupResult {
  readonly ok: true;
  readonly dryRun: boolean;
  readonly vaultDir: string;
  readonly mcpUrl: string | null;
  readonly files: readonly SetupFileEntry[];
  readonly nextSteps: readonly string[];
}

interface TemplateEntry {
  readonly relativePath: string;
  readonly sourcePath: string;
}

const HERE = path.dirname(fileURLToPath(import.meta.url));

function assertNoSymlinkPath(candidate: string): void {
  try {
    const stat = fs.lstatSync(candidate);
    if (stat.isSymbolicLink()) {
      throw new Error(`Refusing symlink path: ${candidate}`);
    }
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && (err as { code?: unknown }).code === 'ENOENT') {
      return;
    }
    throw err;
  }
}

function assertSafeVaultRoot(resolvedTarget: string): void {
  const parsed = path.parse(resolvedTarget);
  const relFromRoot = resolvedTarget.slice(parsed.root.length);
  const parts = relFromRoot.split(path.sep).filter(Boolean);
  let prefix = parsed.root;

  for (const part of parts) {
    prefix = path.join(prefix, part);
    if (process.platform === 'darwin' && /^\/(tmp|var|etc)$/.test(prefix)) {
      continue;
    }
    assertNoSymlinkPath(prefix);
  }

  if (fs.existsSync(resolvedTarget) && !fs.lstatSync(resolvedTarget).isDirectory()) {
    throw new Error(`Vault target exists and is not a directory: ${resolvedTarget}`);
  }
}

function assertNoSymlinkInRelativeChain(rootDir: string, relativePath: string): void {
  const parts = relativePath.split(/[\\/]+/).filter(Boolean);
  let cur = rootDir;
  assertNoSymlinkPath(cur);
  for (const part of parts) {
    cur = path.join(cur, part);
    assertNoSymlinkPath(cur);
  }
}

export function resolveTemplateDir(explicitDir?: string): string {
  const candidates = explicitDir
    ? [path.resolve(explicitDir)]
    : [
        path.resolve(HERE, '..', 'templates', 'buyer-vault'),
        path.resolve(HERE, '..', '..', 'templates', 'buyer-vault'),
      ];

  for (const dir of candidates) {
    assertNoSymlinkPath(dir);
    if (fs.existsSync(dir) && fs.lstatSync(dir).isDirectory()) {
      return dir;
    }
  }
  throw new Error(`Buyer vault template directory not found (checked: ${candidates.join(', ')})`);
}

function walkTemplates(rootDir: string, subDir = ''): TemplateEntry[] {
  const absDir = subDir ? path.join(rootDir, subDir) : rootDir;
  const entries = fs
    .readdirSync(absDir, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const out: TemplateEntry[] = [];

  for (const entry of entries) {
    const rel = subDir ? path.join(subDir, entry.name) : entry.name;
    const full = path.join(rootDir, rel);
    if (entry.isSymbolicLink()) {
      throw new Error(`Refusing symlink inside template directory: ${full}`);
    }
    if (entry.isDirectory()) {
      out.push(...walkTemplates(rootDir, rel));
    } else if (entry.isFile()) {
      const rawRel = rel.split(path.sep).join('/');
      const relativePath = rawRel === 'gitignore' ? '.gitignore' : rawRel;
      out.push({ relativePath, sourcePath: full });
    }
  }
  return out.sort((a, b) =>
    a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0,
  );
}

function atomicWriteFile(destPath: string, content: Buffer): void {
  const tmpPath = `${destPath}.tmp.${crypto.randomBytes(6).toString('hex')}`;
  fs.writeFileSync(tmpPath, content, { flag: 'wx', mode: 0o644 });
  fs.chmodSync(tmpPath, 0o644);
  fs.renameSync(tmpPath, destPath);
}

export function buildNextSteps(vaultDir: string, mcpUrl: string | null): readonly string[] {
  const connectUrl = mcpUrl ?? 'https://<your-worker>.workers.dev/mcp';
  return [
    `1. Review ${vaultDir}/initiatives.md, style.md, and rules.json (replace @example.* placeholders; keep zero mail content or secrets in git).`,
    `2. Initialize your private GitHub vault: (cd ${JSON.stringify(vaultDir)} && git init && git add . && git commit -s -m "chore: initialize Assistwen buyer vault")`,
    '3. Deploy your $0 Cloudflare Edge Worker + SQLite Durable Object from an Assistwen checkout (if installed via npm, run: git clone https://github.com/Colorado-Startups/assistwen.git && cd assistwen): cp worker/wrangler.example.jsonc worker/wrangler.jsonc && npx wrangler secret put LINK_HMAC_SECRET --config worker/wrangler.jsonc && npx wrangler secret put MCP_BEARER_TOKEN --config worker/wrangler.jsonc && npx wrangler deploy --config worker/wrangler.jsonc',
    `4. Connect your AI Desktop app over Remote /mcp: assistwen-connect --client all --url ${connectUrl}`,
  ];
}

export function initBuyerVault(targetDir: string, options: SetupOptions = {}): SetupResult {
  if (!targetDir || !targetDir.trim()) {
    throw new Error('Vault directory path is required');
  }

  const dryRun = Boolean(options.dryRun);
  const force = Boolean(options.force);
  const mcpUrl = options.workerUrl && options.workerUrl.trim() ? validateMcpUrl(options.workerUrl) : null;
  const resolvedTarget = path.resolve(targetDir);

  assertSafeVaultRoot(resolvedTarget);
  const templateDir = resolveTemplateDir(options.templateDir);
  const templates = walkTemplates(templateDir);
  if (templates.length === 0) {
    throw new Error(`No template files found in ${templateDir}`);
  }

  if (!dryRun && !fs.existsSync(resolvedTarget)) {
    fs.mkdirSync(resolvedTarget, { recursive: true, mode: 0o755 });
  }

  const files: SetupFileEntry[] = [];
  for (const tpl of templates) {
    assertNoSymlinkInRelativeChain(resolvedTarget, tpl.relativePath);
    const destPath = path.join(resolvedTarget, tpl.relativePath);
    const exists = fs.existsSync(destPath);

    if (exists && !force) {
      files.push({
        relativePath: tpl.relativePath,
        targetPath: destPath,
        status: dryRun ? 'would-skip' : 'skipped',
      });
      continue;
    }

    if (dryRun) {
      files.push({
        relativePath: tpl.relativePath,
        targetPath: destPath,
        status: 'would-create',
      });
      continue;
    }

    fs.mkdirSync(path.dirname(destPath), { recursive: true, mode: 0o755 });
    assertNoSymlinkInRelativeChain(resolvedTarget, tpl.relativePath);
    const content = fs.readFileSync(tpl.sourcePath);
    atomicWriteFile(destPath, content);
    files.push({
      relativePath: tpl.relativePath,
      targetPath: destPath,
      status: 'created',
    });
  }

  return {
    ok: true,
    dryRun,
    vaultDir: resolvedTarget,
    mcpUrl,
    files,
    nextSteps: buildNextSteps(resolvedTarget, mcpUrl),
  };
}

interface ParsedCliArgs {
  vaultDir: string;
  workerUrl: string;
  dryRun: boolean;
  force: boolean;
  json: boolean;
  help: boolean;
}

export function parseSetupArgs(argv: readonly string[]): ParsedCliArgs {
  const opts: ParsedCliArgs = {
    vaultDir: './assistwen-vault',
    workerUrl: '',
    dryRun: false,
    force: false,
    json: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--force') {
      opts.force = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--vault-dir') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing value for --vault-dir');
      opts.vaultDir = next;
      i++;
    } else if (arg.startsWith('--vault-dir=')) {
      const val = arg.slice('--vault-dir='.length);
      if (!val) throw new Error('Missing value for --vault-dir');
      opts.vaultDir = val;
    } else if (arg === '--worker-url') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing value for --worker-url');
      opts.workerUrl = next;
      i++;
    } else if (arg.startsWith('--worker-url=')) {
      const val = arg.slice('--worker-url='.length);
      if (!val) throw new Error('Missing value for --worker-url');
      opts.workerUrl = val;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  return opts;
}

function formatHelp(): string {
  return [
    'Usage: assistwen-setup [options]',
    '',
    'Scaffold a zero-secret Assistwen buyer GitHub Vault for $0 Linux/macOS OSS self-hosting.',
    '',
    'Options:',
    '  --vault-dir <dir>   Target vault directory (default: ./assistwen-vault)',
    '  --worker-url <url>  Deployed Cloudflare Worker HTTPS URL for next-step commands',
    '  --dry-run           Preview files without writing anything to disk',
    '  --force             Overwrite existing template files in the target directory',
    '  --json              Emit machine-readable JSON output',
    '  -h, --help          Show this help text',
    '',
  ].join('\n');
}

export function formatSetupSummary(result: SetupResult): string {
  const mode = result.dryRun ? 'dry-run' : 'ready';
  const lines = [
    `Assistwen Buyer Vault (${mode}): ${result.vaultDir}`,
    ...result.files.map((f) => `  [${f.status}] ${f.relativePath}`),
    '',
    'Next steps:',
    ...result.nextSteps.map((step) => `  ${step}`),
    '',
  ];
  return lines.join('\n');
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
  try {
    const args = parseSetupArgs(process.argv.slice(2));
    if (args.help) {
      process.stdout.write(formatHelp());
      process.exit(0);
    }
    const result = initBuyerVault(args.vaultDir, {
      ...(args.workerUrl ? { workerUrl: args.workerUrl } : {}),
      dryRun: args.dryRun,
      force: args.force,
    });
    if (args.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      process.stdout.write(formatSetupSummary(result));
    }
  } catch (err) {
    process.stderr.write(`assistwen-setup error: ${(err as Error).message}\n`);
    process.exit(1);
  }
}
