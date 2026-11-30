#!/usr/bin/env node
/**
 * Read the WorkBuddy access token from the local desktop session.
 *
 * Three branches are tried in order:
 *   1. Plaintext JSON session (5.3.8+): plain Node.js.
 *   2. Encrypted $wbEncrypted envelope (5.11+): unlock-token.js launched by
 *      the desktop executable with ELECTRON_RUN_AS_NODE=1.
 *   3. Legacy state.vscdb: Electron safeStorage decryption.
 *
 * stdout protocol (filter by prefix; never capture stdout as one value):
 *   DECRYPT_RESULT:<accessToken>
 *   DECRYPT_RESULT:ERR <reason>
 *   ACCOUNT_UID:<uid>
 *   AUTH_DOMAIN:<domain>
 *   ENTERPRISE_ID:<id>
 *
 * Security: the token is written to stdout only. Never redirect it to a
 * file, paste it, or commit it. Safety notices go to stderr so they do not
 * contaminate the stdout pipe.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

// Electron is required only by branch 3. A failed require keeps branches 1
// and 2 available under plain Node.js.
let app = null;
let safeStorage = null;
try {
  const electron = require('electron');
  app = electron.app || null;
  safeStorage = electron.safeStorage || null;
} catch (_) {
  // Running without Electron: legacy branch is disabled.
}

// Flush stdout before exit. Calling app.exit() immediately after a write can
// truncate stdout in some environments.
function emitAndExit(code, line) {
  process.stdout.write(line + '\n');
  const exitFn = app ? () => app.exit(code) : () => process.exit(code);
  setTimeout(exitFn, 200);
}

function desktopAuthFileCandidates() {
  const home = os.homedir();
  const xdg = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  const rel = path.join('CodeBuddyExtension', 'Data', 'Public', 'auth', 'workbuddy-desktop.info');
  if (process.platform === 'darwin') {
    return [path.join(home, 'Library', 'Application Support', rel)];
  }
  if (process.platform === 'win32') {
    const out = [];
    // Recent desktop builds write to LOCALAPPDATA, not APPDATA.
    if (process.env.LOCALAPPDATA) out.push(path.join(process.env.LOCALAPPDATA, rel));
    if (process.env.APPDATA) out.push(path.join(process.env.APPDATA, rel));
    return out;
  }
  return [path.join(xdg, rel)];
}

function legacyVscdbCandidates() {
  const home = os.homedir();
  const xdg = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  const roots = ['WorkBuddy', 'CodeBuddy'].map((name) => {
    if (process.platform === 'darwin') {
      return path.join(home, 'Library', 'Application Support', name);
    }
    if (process.platform === 'win32') {
      return path.join(process.env.APPDATA || '', name);
    }
    return path.join(xdg, name);
  });
  return roots.map((root) => path.join(root, 'User', 'globalStorage', 'state.vscdb'));
}

const SESSION_KEYS = [
  'secret://{"extensionId":"tencent-cloud.coding-copilot","key":"planning-genie.new.accessTokencn"}',
];

// node:sqlite first; python3 fallback is opt-in because it widens the local
// execution trust boundary.
function readValue(dbPath, key) {
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const row = db.prepare('SELECT value FROM ItemTable WHERE key = ?').get(key);
    db.close();
    return row ? row.value : null;
  } catch (_) {
    if (process.env.WB_CHECKIN_ALLOW_PY_FALLBACK !== '1') {
      throw new Error(
        'node:sqlite is unavailable and the python3 fallback is disabled. ' +
        'Set WB_CHECKIN_ALLOW_PY_FALLBACK=1 to enable it.',
      );
    }
    try {
      const script =
        "import sqlite3,sys,json;c=sqlite3.connect(sys.argv[1]);" +
        "r=c.execute('SELECT value FROM ItemTable WHERE key=?',(sys.argv[2],)).fetchone();" +
        "print(json.dumps(r[0]) if r else '')";
      const out = execFileSync('python3', ['-c', script, dbPath, key], {
        encoding: 'utf8',
        timeout: 15000,
      }).trim();
      return out ? JSON.parse(out) : null;
    } catch (e) {
      throw new Error('cannot read session database (need node:sqlite or python3): ' + e.message);
    }
  }
}

function toBuffer(parsed) {
  if (parsed && parsed.type === 'Buffer' && Array.isArray(parsed.data)) {
    return Buffer.from(parsed.data);
  }
  if (typeof parsed === 'string') return Buffer.from(parsed, 'base64');
  if (Buffer.isBuffer(parsed)) return parsed;
  return null;
}

function accountLines(token, auth) {
  const acct = (auth && auth.account) || {};
  const authObj = (auth && auth.auth) || {};
  const uid = acct.uid != null ? String(acct.uid) : '';
  const domain = authObj.domain != null ? String(authObj.domain) : '';
  const eid = acct.enterpriseId != null ? String(acct.enterpriseId) : '';
  return 'DECRYPT_RESULT:' + token + '\nACCOUNT_UID:' + uid +
    '\nAUTH_DOMAIN:' + domain + '\nENTERPRISE_ID:' + eid;
}

function safetyNotice(branch) {
  process.stderr.write(
    '[security] accessToken read from ' + branch +
    '; for official API use only. Do not log, share, or commit it.\n',
  );
}

// ---- Branch 1: plaintext session file (5.3.8+) ----
for (const f of desktopAuthFileCandidates()) {
  if (!fs.existsSync(f)) continue;
  try {
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    const token = j && j.auth && j.auth.accessToken;
    if (token && typeof token === 'string') {
      safetyNotice('the plaintext session file');
      emitAndExit(0, accountLines(token, j));
      return;
    }
  } catch (_) {
    // Missing token or mid-write file: fall through to the next branch.
  }
}

// ---- Branch 2: encrypted envelope (5.11+) ----
function findWorkBuddyExe() {
  const explicit = process.env.WB_CHECKIN_WORKBUDDY_EXE;
  if (explicit && fs.existsSync(explicit)) return explicit;

  const candidates = [];
  if (process.env.WORKBUDDY_APP_PATH) {
    let dir = path.dirname(process.env.WORKBUDDY_APP_PATH);
    while (dir !== path.dirname(dir) && path.basename(dir) !== 'WorkBuddy') {
      dir = path.dirname(dir);
    }
    if (path.basename(dir) === 'WorkBuddy') candidates.push(path.join(dir, 'WorkBuddy.exe'));
  }
  if (process.env.LOCALAPPDATA) {
    candidates.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'WorkBuddy', 'WorkBuddy.exe'));
  }
  if (process.env.ProgramFiles) {
    candidates.push(path.join(process.env.ProgramFiles, 'WorkBuddy', 'WorkBuddy.exe'));
  }
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return '';
}

function tryEncryptedAuthFile() {
  for (const f of desktopAuthFileCandidates()) {
    if (!fs.existsSync(f)) continue;
    let field = null;
    try {
      const j = JSON.parse(fs.readFileSync(f, 'utf8'));
      field = j && j.auth && j.auth.accessToken;
    } catch (_) {
      continue;
    }
    if (!field || typeof field !== 'object' || field.$wbEncrypted !== 1) continue;

    const exe = findWorkBuddyExe();
    if (!exe) {
      emitAndExit(
        7,
        'DECRYPT_RESULT:ERR encrypted session detected but the desktop executable was not found; ' +
        'set WB_CHECKIN_WORKBUDDY_EXE to its path',
      );
      return true;
    }
    try {
      const unlockJs = path.join(__dirname, 'unlock-token.js');
      const childEnv = Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1' });
      const out = execFileSync(exe, [unlockJs], {
        encoding: 'utf8',
        timeout: 30000,
        env: childEnv,
        stdio: ['ignore', 'pipe', 'ignore'],
      });

      let token = '', uid = '', domain = '', eid = '';
      for (const line of String(out).split(/\r?\n/)) {
        if (line.indexOf('WB_TOKEN:') === 0) token = line.slice(9).trim();
        else if (line.indexOf('WB_UID:') === 0) uid = line.slice(7).trim();
        else if (line.indexOf('WB_DOMAIN:') === 0) domain = line.slice(10).trim();
        else if (line.indexOf('WB_EID:') === 0) eid = line.slice(7).trim();
      }
      if (token && token.indexOf('ERR ') !== 0) {
        safetyNotice('the encrypted session envelope');
        emitAndExit(
          0,
          'DECRYPT_RESULT:' + token + '\nACCOUNT_UID:' + uid +
          '\nAUTH_DOMAIN:' + domain + '\nENTERPRISE_ID:' + eid,
        );
        return true;
      }
      emitAndExit(7, 'DECRYPT_RESULT:ERR unlock failed (' + (token || 'no output') + ')');
      return true;
    } catch (e) {
      emitAndExit(
        7,
        'DECRYPT_RESULT:ERR failed to launch the desktop executable: ' +
        (e && e.message ? e.message : String(e)),
      );
      return true;
    }
  }
  return false;
}
if (tryEncryptedAuthFile()) return;

// ---- Branch 3: legacy state.vscdb ----
if (!app || !safeStorage) {
  emitAndExit(
    6,
    'DECRYPT_RESULT:ERR no plaintext session file found and Electron is unavailable; ' +
    'sign in to the desktop app or supply WB_CHECKIN_ELECTRON for legacy accounts',
  );
  return;
}

const APP_NAME = process.env.WB_CHECKIN_APP_NAME || 'WorkBuddy';
app.setName(APP_NAME);

let raw = null;
let legacyReadErr = null;
for (const db of legacyVscdbCandidates()) {
  if (!fs.existsSync(db)) continue;
  for (const key of SESSION_KEYS) {
    try {
      const value = readValue(db, key);
      if (value) {
        raw = value;
        break;
      }
    } catch (e) {
      legacyReadErr = e;
    }
  }
  if (raw) break;
}
if (!raw) {
  const hint = legacyReadErr ? ' (' + legacyReadErr.message + ')' : '';
  emitAndExit(
    2,
    'DECRYPT_RESULT:ERR no local session found in any supported format' + hint,
  );
  return;
}

app.whenReady().then(() => {
  if (!safeStorage.isEncryptionAvailable()) {
    emitAndExit(3, 'DECRYPT_RESULT:ERR system encryption is unavailable');
    return;
  }
  try {
    const buf = toBuffer(JSON.parse(raw));
    if (!buf) throw new Error('unknown storage format');
    const session = JSON.parse(safeStorage.decryptString(buf));
    const token = session && session.auth && session.auth.accessToken;
    if (token) {
      safetyNotice('the legacy state.vscdb session');
      emitAndExit(0, accountLines(token, session));
      return;
    }
    emitAndExit(4, 'DECRYPT_RESULT:ERR session contains no accessToken');
  } catch (e) {
    emitAndExit(4, 'DECRYPT_RESULT:ERR decryption failed: ' + e.message);
  }
});
