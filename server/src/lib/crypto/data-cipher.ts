import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

/**
 * Application-level encryption of sensitive fields (doc 05 §5): TOTP secrets, identity document
 * numbers, employee identity number and salary, SMS aggregator tokens.
 *
 * - Dedicated key `DATA_ENCRYPTION_KEY` (32 bytes), never derived from the JWT secret.
 * - Envelope `v{keyId}:{iv}.{tag}.{ciphertext}` (base64url, AES-256-GCM). The key id travels with
 *   the ciphertext, so several keys can coexist: encryption always uses the current key,
 *   decryption picks the key named by the envelope (rotation, doc 05 §5).
 * - The field purpose is bound as GCM additional data: a ciphertext copied into another column
 *   does not decrypt.
 * - Legacy envelopes `v1.{iv}.{tag}.{ct}` (key derived with HKDF from the JWT secret, before
 *   FIX-8a) stay readable while `legacySecret` is configured, until re-encrypted.
 */
export type CipherPurpose =
  'mfa.totp' | 'guests.id_doc' | 'hr.id_number' | 'hr.salary' | 'sms.token';

/** HKDF salt / info of the pre-FIX-8a derivations (per purpose). */
const LEGACY_DERIVATION: Partial<Record<CipherPurpose, [string, string]>> = {
  'mfa.totp': ['hm-mfa', 'totp-secret-v1'],
  'guests.id_doc': ['hm-guests', 'id-doc-number-v1'],
  'hr.id_number': ['hm-guests', 'id-doc-number-v1'],
};

export interface DataKey {
  id: number;
  key: Buffer;
}

export interface DataCipherOptions {
  current: DataKey;
  /** Older keys, kept for decryption only. */
  previous?: readonly DataKey[];
  /** JWT secret of the legacy (pre-FIX-8a) ciphertexts; omit once everything is re-encrypted. */
  legacySecret?: string | undefined;
}

const ENVELOPE = /^v(\d{1,6}):([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]*)$/;
const LEGACY = /^v1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]*)$/;

export class DataCipherError extends Error {
  override readonly name = 'DataCipherError';
}

export class DataCipher {
  private readonly keys = new Map<number, Buffer>();
  private readonly legacyKeys = new Map<CipherPurpose, Buffer>();
  readonly currentKeyId: number;

  constructor(private readonly opts: DataCipherOptions) {
    for (const k of [opts.current, ...(opts.previous ?? [])]) {
      if (k.key.length !== 32) throw new DataCipherError(`Data key v${k.id} must be 32 bytes`);
      if (this.keys.has(k.id)) throw new DataCipherError(`Data key v${k.id} is declared twice`);
      this.keys.set(k.id, k.key);
    }
    this.currentKeyId = opts.current.id;
  }

  /** Known key ids (current first). */
  keyIds(): number[] {
    return [...this.keys.keys()];
  }

  get acceptsLegacy(): boolean {
    return !!this.opts.legacySecret;
  }

  encrypt(plain: string, purpose: CipherPurpose): string {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.opts.current.key, iv);
    c.setAAD(aad(purpose));
    const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return `v${this.currentKeyId}:${b64(iv)}.${b64(c.getAuthTag())}.${b64(enc)}`;
  }

  decrypt(payload: string, purpose: CipherPurpose): string {
    const m = ENVELOPE.exec(payload);
    if (m) {
      const key = this.keys.get(Number(m[1]));
      if (!key) throw new DataCipherError(`Unknown data key v${m[1]}`);
      return open(key, m[2]!, m[3]!, m[4]!, aad(purpose));
    }
    const l = LEGACY.exec(payload);
    if (l) {
      const key = this.legacyKey(purpose);
      if (!key) throw new DataCipherError('Legacy ciphertext and no legacy key configured');
      return open(key, l[1]!, l[2]!, l[3]!, null);
    }
    throw new DataCipherError('Unsupported ciphertext format');
  }

  /** Key id of an envelope (`'legacy'` for pre-FIX-8a ciphertexts, null if unrecognised). */
  keyIdOf(payload: string): number | 'legacy' | null {
    const m = ENVELOPE.exec(payload);
    if (m) return Number(m[1]);
    return LEGACY.test(payload) ? 'legacy' : null;
  }

  /** True when the ciphertext is not under the current key (legacy or older key). */
  needsRotation(payload: string): boolean {
    return this.keyIdOf(payload) !== this.currentKeyId;
  }

  /** Re-encrypts under the current key; null when already current (idempotent). */
  rotate(payload: string, purpose: CipherPurpose): string | null {
    if (!this.needsRotation(payload)) return null;
    return this.encrypt(this.decrypt(payload, purpose), purpose);
  }

  private legacyKey(purpose: CipherPurpose): Buffer | null {
    const secret = this.opts.legacySecret;
    const d = LEGACY_DERIVATION[purpose];
    if (!secret || !d) return null;
    let k = this.legacyKeys.get(purpose);
    if (!k) {
      k = Buffer.from(hkdfSync('sha256', secret, d[0], d[1], 32));
      this.legacyKeys.set(purpose, k);
    }
    return k;
  }
}

const b64 = (b: Buffer) => b.toString('base64url');
const aad = (purpose: CipherPurpose) => Buffer.from(`hm:${purpose}`, 'utf8');

function open(key: Buffer, iv: string, tag: string, enc: string, ad: Buffer | null): string {
  try {
    const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
    if (ad) d.setAAD(ad);
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(enc, 'base64url')), d.final()]).toString('utf8');
  } catch {
    throw new DataCipherError('Decryption failed (wrong key or tampered data)');
  }
}

/** Decodes a base64 (or base64url) 32-byte key; throws a readable error otherwise. */
export function decodeDataKey(value: string, label: string): Buffer {
  const buf = Buffer.from(
    value.trim(),
    value.includes('-') || value.includes('_') ? 'base64url' : 'base64',
  );
  if (buf.length !== 32) throw new DataCipherError(`${label} must be 32 bytes encoded in base64`);
  return buf;
}

/** `3:base64,2:base64` → keys (older keys kept for decryption). */
export function parseOldKeys(csv: string): DataKey[] {
  return csv
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const i = entry.indexOf(':');
      const id = Number(entry.slice(0, i));
      if (i <= 0 || !Number.isInteger(id) || id < 1)
        throw new DataCipherError('DATA_ENCRYPTION_OLD_KEYS entries must be `<id>:<base64 key>`');
      return { id, key: decodeDataKey(entry.slice(i + 1), `DATA_ENCRYPTION_OLD_KEYS v${id}`) };
    });
}

/**
 * Development / test fallback when no key is configured: a fixed, public key (never derived from
 * the JWT secret). Refused in staging and production by `loadConfig`.
 */
export const DEV_FALLBACK_DATA_KEY: Buffer = Buffer.from(
  hkdfSync('sha256', 'hm-dev-only-data-key', 'hm-data-dev', 'not-for-production', 32),
);
