// SPDX-License-Identifier: Apache-2.0
// Read-only macOS Keychain password lookup via security find-generic-password.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

/**
 * Read a password from the macOS Keychain.
 * Read-only by design: Assistwen never writes credentials. Users add each item
 * directly with `security add-generic-password` so secret values never touch config files.
 */
export async function keychainPassword(service: string, account: string): Promise<string> {
  try {
    const { stdout } = await exec('security',
      ['find-generic-password', '-s', service, '-a', account, '-w']);
    return stdout.trim();
  } catch {
    throw new Error(
      `No Keychain item "${service}" for ${account}. Create it yourself with:\n` +
      `  security add-generic-password -a ${account} -s ${service} -w\n` +
      `(-w prompts securely so the password stays out of shell history.)`,
    );
  }
}
