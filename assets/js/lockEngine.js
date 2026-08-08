// ==========================================================================
// LOCK ENGINE — local PIN lock + optional biometric unlock
//
// This protects entry to the whole app (before the profile picker even
// shows), so it's stored under its own top-level localStorage key,
// completely separate from any individual profile's finance data. There is
// no server involved anywhere in this app, so this is a *local* lock: it
// keeps someone picking up the device from casually browsing your data, but
// (like the rest of this app, by design) it isn't defending against a
// determined attacker with access to the browser's storage. The PIN is
// never stored in plain text — only a salted SHA-256 hash of it.
// ==========================================================================

const LOCK_KEY = 'ledgerAppLock';

function defaultConfig() {
  return {
    enabled: false,
    pinHash: null,
    salt: null,
    autoLockMinutes: 5, // 0 = never auto-lock
    biometricCredentialId: null,
    createdAt: null,
  };
}

export function getLockConfig() {
  try {
    const raw = localStorage.getItem(LOCK_KEY);
    if (!raw) return defaultConfig();
    return { ...defaultConfig(), ...JSON.parse(raw) };
  } catch (e) {
    return defaultConfig();
  }
}

function saveLockConfig(cfg) {
  localStorage.setItem(LOCK_KEY, JSON.stringify(cfg));
}

export function isLockEnabled() {
  return getLockConfig().enabled === true;
}

export function isBiometricEnabled() {
  return !!getLockConfig().biometricCredentialId;
}

export function getAutoLockMinutes() {
  return getLockConfig().autoLockMinutes;
}

export function setAutoLockMinutes(minutes) {
  const cfg = getLockConfig();
  cfg.autoLockMinutes = Math.max(0, Math.round(Number(minutes) || 0));
  saveLockConfig(cfg);
  return cfg;
}

/* ---------------- Hashing ---------------- */

export function cryptoAvailable() {
  return typeof crypto !== 'undefined' && !!crypto.subtle;
}

function bytesToHex(buf) {
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

function randomSalt() {
  const arr = new Uint8Array(16);
  crypto.getRandomValues(arr);
  return bytesToHex(arr);
}

async function hashPin(pin, salt) {
  const enc = new TextEncoder();
  const data = enc.encode(`${salt}:${pin}`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return bytesToHex(digest);
}

function validatePinFormat(pin) {
  if (!/^\d{4}$/.test(pin || '')) {
    throw new Error('PIN must be exactly 4 digits.');
  }
}

export const PIN_LENGTH = 4;

/** Sets (or replaces) the PIN and enables the lock. Does not require the
 *  old PIN — callers that need to *change* an existing PIN should verify
 *  the current one first via verifyPin(). */
export async function setPin(pin) {
  if (!cryptoAvailable()) throw new Error('App Lock needs a secure connection (HTTPS or a local server) — it can\u2019t run when this file is opened directly.');
  validatePinFormat(pin);
  const cfg = getLockConfig();
  const salt = randomSalt();
  cfg.salt = salt;
  cfg.pinHash = await hashPin(pin, salt);
  cfg.enabled = true;
  if (!cfg.createdAt) cfg.createdAt = new Date().toISOString();
  saveLockConfig(cfg);
  return cfg;
}

export async function verifyPin(pin) {
  const cfg = getLockConfig();
  if (!cfg.enabled || !cfg.pinHash || !cfg.salt) return false;
  if (!cryptoAvailable()) throw new Error('App Lock needs a secure connection (HTTPS or a local server) to verify your PIN here.');
  const hash = await hashPin(pin || '', cfg.salt);
  return hash === cfg.pinHash;
}

export async function changePin(currentPin, newPin) {
  const ok = await verifyPin(currentPin);
  if (!ok) throw new Error('Current PIN is incorrect.');
  return setPin(newPin);
}

/** Turns the lock off. Requires the correct current PIN — this is a
 *  deliberate choice: locking is only meaningful if turning it off needs
 *  the same credential that unlocking does. */
export async function disableLock(pin) {
  const ok = await verifyPin(pin);
  if (!ok) throw new Error('Incorrect PIN.');
  saveLockConfig(defaultConfig());
}

/** "Forgot PIN" recovery path. There's no server and nothing to recover
 *  from, so the only honest option is a full local reset — this clears the
 *  lock config itself but deliberately does NOT touch profile data, so it
 *  should always be paired in the UI with a clear warning about what it
 *  does and does not erase. */
export function forceResetLock() {
  saveLockConfig(defaultConfig());
}

/* ---------------- Biometric (WebAuthn), progressive enhancement ----------------
 * There's no server to verify a signed assertion against, so this is a
 * *local-trust* biometric unlock: we ask the platform authenticator
 * (Face ID / Touch ID / Windows Hello / Android biometrics) to produce an
 * assertion for a credential that lives only on this device. The browser
 * won't release that assertion without a successful biometric/device
 * check, so it's still a meaningful gate — it just isn't cryptographically
 * verified server-side the way a real WebAuthn login would be. Requires a
 * secure context (HTTPS or localhost); feature-detected and hidden
 * entirely when unavailable. */

export function webAuthnSupported() {
  return typeof window !== 'undefined' && !!window.PublicKeyCredential && !!navigator.credentials;
}

function randomChallenge() {
  const arr = new Uint8Array(32);
  crypto.getRandomValues(arr);
  return arr;
}

export async function registerBiometric() {
  if (!webAuthnSupported()) throw new Error('Biometric unlock isn\u2019t supported on this device/browser.');
  const cfg = getLockConfig();
  if (!cfg.enabled) throw new Error('Set a PIN first — biometric unlock is a shortcut on top of it, not a replacement.');
  const userId = new Uint8Array(16);
  crypto.getRandomValues(userId);
  const credential = await navigator.credentials.create({
    publicKey: {
      challenge: randomChallenge(),
      rp: { name: 'Finance Tracker' },
      user: { id: userId, name: 'local-profile', displayName: 'Local Profile' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required' },
      timeout: 60000,
    },
  });
  if (!credential) throw new Error('Biometric setup was cancelled.');
  cfg.biometricCredentialId = bytesToHex(credential.rawId);
  saveLockConfig(cfg);
  return cfg;
}

export async function verifyBiometric() {
  const cfg = getLockConfig();
  if (!cfg.biometricCredentialId) return false;
  const idBytes = new Uint8Array(cfg.biometricCredentialId.match(/.{2}/g).map(h => parseInt(h, 16)));
  const assertion = await navigator.credentials.get({
    publicKey: {
      challenge: randomChallenge(),
      allowCredentials: [{ id: idBytes, type: 'public-key' }],
      userVerification: 'required',
      timeout: 60000,
    },
  });
  return !!assertion;
}

export function disableBiometric() {
  const cfg = getLockConfig();
  cfg.biometricCredentialId = null;
  saveLockConfig(cfg);
}
