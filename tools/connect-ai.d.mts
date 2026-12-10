// SPDX-License-Identifier: Apache-2.0
export const ALLOWED_CLIENTS: readonly [
  'antigravity',
  'gemini',
  'opencode',
  'devin',
  'goose',
  'zed',
  'claude',
  'copilot',
];

export function normalizeClient(client: string): string;
export function validateMcpUrl(rawUrl: string): string;
export function stripJsoncComments(source: string): string;
export function mergeGooseYaml(existingText: string, mcpUrl: string, uninstall?: boolean): string;
export function mergeJsonConfig(existingText: string, client: string, mcpUrl: string, uninstall?: boolean): string;
export function resolveClientPath(
  client: string,
  options?: { configPath?: string; homeDir?: string; platform?: string; appData?: string; cwd?: string },
): string;
export function connectClient(
  client: string,
  mcpUrl: string,
  options?: { configPath?: string; homeDir?: string; platform?: string; appData?: string; cwd?: string; dryRun?: boolean },
): { ok: boolean; dryRun: boolean; client: string; path: string; mcpUrl: string; backupPath?: string | null; content: string };
export function uninstallClient(
  client: string,
  options?: { configPath?: string; homeDir?: string; platform?: string; appData?: string; cwd?: string; dryRun?: boolean },
): { ok: boolean; dryRun: boolean; client: string; path: string; changed: boolean; backupPath?: string | null; content?: string };
