import type { CipherPurpose, DataCipher } from '../../lib/crypto/data-cipher.js';

/**
 * Identity document numbers at rest (`guests.id_doc_number_enc`, police snapshots, employees):
 * AES-256-GCM under the dedicated data key (`lib/crypto/data-cipher`, envelope `v{keyId}:…`).
 */
export function encryptIdNumber(
  plain: string,
  cipher: DataCipher,
  purpose: CipherPurpose = 'guests.id_doc',
): string {
  return cipher.encrypt(plain, purpose);
}

export function decryptIdNumber(
  payload: string,
  cipher: DataCipher,
  purpose: CipherPurpose = 'guests.id_doc',
): string {
  return cipher.decrypt(payload, purpose);
}

/** `••••1234`: only the last 4 characters are ever returned by the API. */
export function maskIdNumber(plain: string): string {
  return `••••${plain.slice(-4)}`;
}
