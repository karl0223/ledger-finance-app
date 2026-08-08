// ==========================================================================
// SETTINGS — app-wide preferences
// ==========================================================================
import { getState, persist, resetApplication, replaceState, exportJSON } from './storage.js';
import { download } from './utilities.js';
import { cryptoAvailable } from './lockEngine.js';

export function getSettings() { return getState().settings; }

export function updateSettings(patch) {
  const s = getState();
  Object.assign(s.settings, patch);
  persist();
  window.__LEDGER_SETTINGS__ = s.settings;
  applyTheme(s.settings.theme);
  return s.settings;
}

export function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme === 'light' ? 'light' : 'dark');
}

export function exportBackupJSON() {
  download('finance-backup.json', exportJSON(), 'application/json');
  recordBackupTimestamp();
}

export function importBackupJSON(jsonText) {
  const parsed = JSON.parse(jsonText);
  return replaceState(parsed);
}

export function resetApp(withSample = true) {
  return resetApplication(withSample);
}

/* ---------------- Backup staleness tracking ---------------- */

export function recordBackupTimestamp() {
  const s = getState();
  s.settings.lastBackupAt = new Date().toISOString();
  persist();
}

export function backupStatus() {
  const s = getState();
  const lastBackupAt = s.settings.lastBackupAt || null;
  const reminderDays = s.settings.backupReminderDays ?? 14;
  const daysSince = lastBackupAt ? Math.floor((Date.now() - new Date(lastBackupAt).getTime()) / 86400000) : null;
  const isStale = reminderDays > 0 && (daysSince === null || daysSince >= reminderDays);
  return { lastBackupAt, reminderDays, daysSince, isStale };
}

export function setBackupReminderDays(days) {
  const s = getState();
  s.settings.backupReminderDays = Math.max(0, Math.round(Number(days) || 0));
  persist();
}

/* ---------------- Encrypted backup ----------------
 * AES-256-GCM with a PBKDF2-derived key (150k iterations, SHA-256), so a
 * backup file is safe to place in a cloud-synced folder without exposing
 * plaintext financial data to that provider. GCM's built-in authentication
 * tag means a wrong password or a corrupted/tampered file both fail
 * decryption cleanly — there's no way to silently produce garbage data. */

function bytesToBase64(bytes) {
  let binary = '';
  bytes.forEach(b => { binary += String.fromCharCode(b); });
  return btoa(binary);
}

function base64ToBytes(b64) {
  return Uint8Array.from(atob(b64), c => c.charCodeAt(0));
}

async function deriveBackupKey(password, salt) {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 150000, hash: 'SHA-256' },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

/** Returns the encrypted backup file content as a string — caller is
 *  responsible for actually saving it (download, or the File System Access
 *  API for picking a cloud-synced folder). Records the backup timestamp
 *  once encryption succeeds. */
export async function exportEncryptedBackup(password) {
  if (!cryptoAvailable()) throw new Error('Encrypted backup needs a secure connection (HTTPS or a local server) — it can\u2019t run when this file is opened directly.');
  if (!password || password.length < 6) throw new Error('Use a password of at least 6 characters.');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveBackupKey(password, salt);
  const plaintext = new TextEncoder().encode(exportJSON());
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
  const envelope = {
    ledgerBackup: true,
    encrypted: true,
    version: 1,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    data: bytesToBase64(new Uint8Array(ciphertext)),
    createdAt: new Date().toISOString(),
  };
  recordBackupTimestamp();
  return JSON.stringify(envelope, null, 2);
}

export async function importEncryptedBackup(envelopeJsonText, password) {
  if (!cryptoAvailable()) throw new Error('Encrypted backup needs a secure connection (HTTPS or a local server) to decrypt here.');
  let envelope;
  try { envelope = JSON.parse(envelopeJsonText); } catch (e) { throw new Error('That doesn\u2019t look like a valid backup file.'); }
  if (!envelope.encrypted) throw new Error('This file isn\u2019t an encrypted backup — use "Restore Backup" instead.');
  const salt = base64ToBytes(envelope.salt);
  const iv = base64ToBytes(envelope.iv);
  const key = await deriveBackupKey(password, salt);
  const ciphertext = base64ToBytes(envelope.data);
  let plaintextBuf;
  try {
    plaintextBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
  } catch (e) {
    throw new Error('Wrong password, or the file is corrupted.');
  }
  const parsed = JSON.parse(new TextDecoder().decode(plaintextBuf));
  return replaceState(parsed);
}
