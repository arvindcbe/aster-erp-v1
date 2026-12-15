import { createCipheriv, createDecipheriv, createPublicKey, randomBytes, verify } from 'node:crypto';

const IV_LENGTH = 12;
const TAG_LENGTH = 16;

function parseMasterKey(masterKeyBase64: string): Buffer {
  const key = Buffer.from(masterKeyBase64, 'base64');
  if (key.length !== 32) {
    throw new Error('ASTER_MASTER_KEY must decode to exactly 32 bytes for AES-256-GCM');
  }
  return key;
}

export function encryptSecret(
  plaintext: string,
  masterKeyBase64: string,
  keyId: string,
): { secretEnc: Buffer; secretKeyId: string } {
  const key = parseMasterKey(masterKeyBase64);
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    secretEnc: Buffer.concat([iv, tag, encrypted]),
    secretKeyId: keyId,
  };
}

export function decryptSecret(secretEnc: Buffer, masterKeyBase64: string): string {
  if (secretEnc.length < IV_LENGTH + TAG_LENGTH) {
    throw new Error('Encrypted secret buffer is malformed');
  }
  const key = parseMasterKey(masterKeyBase64);
  const iv = secretEnc.subarray(0, IV_LENGTH);
  const tag = secretEnc.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH);
  const ciphertext = secretEnc.subarray(IV_LENGTH + TAG_LENGTH);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

export function verifyEd25519Signature(
  payloadBytes: Buffer,
  signatureBytes: Buffer,
  publicKeyPemOrDerBase64: string,
): boolean {
  const keyBuffer = Buffer.from(publicKeyPemOrDerBase64, 'base64');
  const publicKey = createPublicKey({
    key: keyBuffer,
    format: 'der',
    type: 'spki',
  });
  return verify(null, payloadBytes, publicKey, signatureBytes);
}
