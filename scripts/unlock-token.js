#!/usr/bin/env node
/**
 * Unlock the access token from a WorkBuddy 5.11+ encrypted local session.
 *
 * WorkBuddy 5.11+ stores auth.accessToken as:
 *   { "$wbEncrypted": 1, "envelope": "<base64 of a JSON envelope>" }
 * The envelope is an AES-256-GCM payload. The at-rest secret is exposed only
 * by the native storage binding inside the desktop executable, so this helper
 * must be launched by that executable with ELECTRON_RUN_AS_NODE=1.
 *
 * stdout protocol (filter by prefix; never capture stdout as one value):
 *   WB_TOKEN:<accessToken>
 *   WB_UID:<account.uid>
 *   WB_DOMAIN:<auth.domain>
 *   WB_EID:<account.enterpriseId>
 * On failure: WB_TOKEN:ERR <reason>
 *
 * The token is written to stdout only. It is never persisted or logged.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

// Length-prefixed encoding used by the desktop client's AAD builder.
function u32(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
}
function lp(s) {
  const b = Buffer.from(s, 'utf8');
  return Buffer.concat([u32(b.length), b]);
}
function buildAad(env, framing) {
  const header = { file: 'WBEF1', field: 'WBEV1' };
  const mode = { file: 1, field: 2 };
  return Buffer.concat([
    Buffer.from('WB-AAD\0', 'ascii'),
    Buffer.from([1]),
    lp(header[framing]),
    lp('sym-v1'),
    u32(env.suite),
    lp(env.keyId),
    Buffer.from([mode[framing]]),
    Buffer.from([0]),
    Buffer.from([0]),
  ]);
}
function openEnvelope(env, key, framing) {
  const d = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(env.nonce, 'base64'),
    { authTagLength: 16 },
  );
  d.setAAD(buildAad(env, framing));
  d.setAuthTag(Buffer.from(env.authTag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(env.ciphertext, 'base64')), d.final()]);
}

function authFileCandidates() {
  const rel = path.join('CodeBuddyExtension', 'Data', 'Public', 'auth', 'workbuddy-desktop.info');
  const home = os.homedir();
  if (process.platform === 'darwin') {
    return [path.join(home, 'Library', 'Application Support', rel)];
  }
  if (process.platform === 'win32') {
    const out = [];
    if (process.env.LOCALAPPDATA) out.push(path.join(process.env.LOCALAPPDATA, rel));
    if (process.env.APPDATA) out.push(path.join(process.env.APPDATA, rel));
    return out;
  }
  return [path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), rel)];
}

let exitCode = 0;
function fail(msg) {
  process.stdout.write('WB_TOKEN:ERR ' + msg + '\n');
  exitCode = 1;
}

try {
  const binding = process._linkedBinding('electron_browser_workbuddy_storage');
  if (!binding || typeof binding.loggerGet !== 'function') {
    throw new Error('native storage binding is not available in this runtime');
  }

  const cfg = JSON.parse(binding.loggerGet());
  if (!cfg || typeof cfg.atRestSecretKey !== 'string') {
    throw new Error('at-rest secret is not available');
  }

  // Protector key = SHA-256 of the UTF-8 at-rest secret. It matches the
  // keyId carried by the token envelope.
  const protectorKey = crypto.createHash('sha256')
    .update(cfg.atRestSecretKey, 'utf8')
    .digest();

  let auth = null;
  for (const f of authFileCandidates()) {
    if (!fs.existsSync(f)) continue;
    try {
      auth = JSON.parse(fs.readFileSync(f, 'utf8'));
      break;
    } catch (_) {
      // File may be mid-write; try the next candidate.
    }
  }
  if (!auth) throw new Error('local session file not found');

  const field = auth.auth && auth.auth.accessToken;
  let token;
  if (typeof field === 'string') {
    token = field;
  } else if (field && field.$wbEncrypted === 1 && typeof field.envelope === 'string') {
    const env = JSON.parse(Buffer.from(field.envelope, 'base64').toString('utf8'));
    token = openEnvelope(env, protectorKey, 'field').toString('utf8');
  } else {
    throw new Error('unknown token storage format');
  }
  if (!token || token.indexOf('ERR') === 0) throw new Error('empty token');

  const acct = auth.account || {};
  const authObj = auth.auth || {};
  process.stdout.write('WB_TOKEN:' + token + '\n');
  process.stdout.write('WB_UID:' + (acct.uid != null ? String(acct.uid) : '') + '\n');
  process.stdout.write('WB_DOMAIN:' + (authObj.domain != null ? String(authObj.domain) : '') + '\n');
  process.stdout.write('WB_EID:' + (acct.enterpriseId != null ? String(acct.enterpriseId) : '') + '\n');
} catch (e) {
  fail(e && e.message ? e.message : String(e));
}

// Delay exit so stdout flushes through the pipe before the caller reads it.
setTimeout(() => process.exit(exitCode), 150);
