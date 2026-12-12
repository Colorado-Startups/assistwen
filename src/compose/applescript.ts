// SPDX-License-Identifier: Apache-2.0
// Safe Apple Mail AppleScript bridge for quoting literals and opening draft reply windows.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { assertSendable, loadIdentityConfig, type IdentityConfig } from '../identity.ts';

const exec = promisify(execFile);

class MailBridgeError extends Error {
  stderr?: string;
  constructor(message: string, stderr?: string) {
    super(message);
    this.name = 'MailBridgeError';
    this.stderr = stderr;
  }
}

/**
 * AppleScript string literal. Backslashes first, then quotes; order matters.
 * Everything crossing this boundary is untrusted data from mail.
 */
export function asLiteral(s: string): string {
  return '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n') + '"';
}

async function osascript(script: string, timeoutMs = 30_000): Promise<string> {
  try {
    const { stdout } = await exec('osascript', ['-e', script], { timeout: timeoutMs });
    return stdout.trim();
  } catch (err) {
    const e = err as { stderr?: string; message: string; killed?: boolean };
    if (e.killed) throw new MailBridgeError('Mail did not respond within the timeout', e.stderr);
    throw new MailBridgeError(`AppleScript failed: ${e.message}`, e.stderr);
  }
}

async function mailIsRunning(): Promise<boolean> {
  const out = await osascript(
    'tell application "System Events" to return (exists (processes where name is "Mail"))');
  return out === 'true';
}

/** Locate a message by RFC Message-ID, scoped to one mailbox. */
async function findMessage(
  messageId: string, mailbox = 'INBOX', account?: string,
): Promise<boolean> {
  const box = account
    ? `mailbox ${asLiteral(mailbox)} of account ${asLiteral(account)}`
    : `mailbox ${asLiteral(mailbox)}`;
  const out = await osascript(`
    tell application "Mail"
      try
        set ms to (messages of ${box} whose message id is ${asLiteral(messageId)})
        return (count of ms) > 0
      on error
        return false
      end try
    end tell`);
  return out === 'true';
}

interface ReplyRequest {
  /** RFC Message-ID of the message being replied to. */
  messageId: string;
  body: string;
  /** Must be the configured public sending address, never a protected login identity. */
  sender: string;
  mailbox?: string;
  account?: string;
  replyToAll?: boolean;
  /** Open the compose window for review instead of sending. Default true. */
  openWindow?: boolean;
  /** Must be explicitly true to actually send. */
  send?: boolean;
}

interface ReplyResult {
  ok: boolean;
  sent: boolean;
  opened: boolean;
  detail: string;
}

/**
 * Reply via Mail's `reply` command so In-Reply-To and References stay intact.
 * Nothing is sent unless `send` is explicitly true.
 */
export async function replyViaMail(
  req: ReplyRequest,
  identity: IdentityConfig = loadIdentityConfig(),
): Promise<ReplyResult> {
  assertSendable(req.sender, identity);
  const openWindow = req.openWindow ?? true;
  const doSend = req.send === true;
  const box = req.account
    ? `mailbox ${asLiteral(req.mailbox ?? 'INBOX')} of account ${asLiteral(req.account)}`
    : `mailbox ${asLiteral(req.mailbox ?? 'INBOX')}`;

  const script = `
    tell application "Mail"
      set matches to (messages of ${box} whose message id is ${asLiteral(req.messageId)})
      if (count of matches) is 0 then return "ERR:not-found"
      set orig to item 1 of matches
      set r to reply orig opening window ${openWindow ? 'true' : 'false'} reply to all ${req.replyToAll ? 'true' : 'false'}
      set content of r to ${asLiteral(req.body)}
      try
        set sender of r to ${asLiteral(req.sender)}
      on error
        return "ERR:sender-rejected"
      end try
      ${doSend ? 'send r' : ''}
      return "OK"
    end tell`;

  const out = await osascript(script, 60_000);
  if (out === 'OK') {
    return {
      ok: true, sent: doSend, opened: openWindow && !doSend,
      detail: doSend ? 'handed to Mail and sent' : 'reply window opened in Mail',
    };
  }
  return { ok: false, sent: false, opened: false, detail: out || 'no response from Mail' };
}

/** Verify a sent message actually landed in Sent. */
async function verifyInSent(subject: string, withinMinutes = 5): Promise<boolean> {
  const out = await osascript(`
    tell application "Mail"
      set cutoff to (current date) - ${withinMinutes * 60}
      repeat with acct in accounts
        try
          set sm to sent mailbox of acct
          set hits to (messages of sm whose subject contains ${asLiteral(subject)} and date sent > cutoff)
          if (count of hits) > 0 then return "true"
        end try
      end repeat
      return "false"
    end tell`);
  return out === 'true';
}
