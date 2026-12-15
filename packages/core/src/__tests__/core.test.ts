import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  addMoney,
  decryptSecret,
  encryptSecret,
  formatMoneyInr,
  generatePublicCode,
  generateUuidV7,
  getIndianFyLabel,
  hasPermission,
  isFloorOnlyRole,
  money,
  parseWeightGrams,
  verifyEd25519Signature,
  withinWeightTolerance,
} from '../index.js';

describe('@aster/core primitives', () => {
  it('computes INR money formatting and FY labels accurately', () => {
    expect(formatMoneyInr(12345600n)).toBe('₹1,23,456.00');
    expect(addMoney(money(500n), money(250n)).amountMinor).toBe(750n);
    expect(getIndianFyLabel(new Date('2026-04-01T00:00:00Z'))).toBe('2026-27');
    expect(getIndianFyLabel(new Date('2026-03-31T10:00:00Z'))).toBe('2025-26');
  });

  it('enforces exact integer-gram weight tolerance', () => {
    expect(parseWeightGrams('12.345')).toBe(12345n);
    expect(withinWeightTolerance('100.200', '100.000', '0.200')).toBe(true);
    expect(withinWeightTolerance('100.201', '100.000', '0.200')).toBe(false);
  });

  it('generates valid Crockford public codes and UUIDv7', () => {
    const code = generatePublicCode(10);
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{10}$/);
    const uuid = generateUuidV7();
    expect(uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('encrypts and decrypts secrets with AES-256-GCM', () => {
    const key = Buffer.alloc(32, 7).toString('base64');
    const { secretEnc, secretKeyId } = encryptSecret('super-secret-token', key, 'v1');
    expect(secretKeyId).toBe('v1');
    expect(decryptSecret(secretEnc, key)).toBe('super-secret-token');
  });

  it('verifies Ed25519 license signatures', () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const spkiBase64 = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    const payload = Buffer.from('{"tenant":"acme"}', 'utf8');
    const sig = sign(null, payload, privateKey);
    expect(verifyEd25519Signature(payload, sig, spkiBase64)).toBe(true);
    expect(verifyEd25519Signature(Buffer.from('{"tenant":"evil"}'), sig, spkiBase64)).toBe(false);
  });

  it('evaluates RBAC permissions and floor-only masking', () => {
    expect(hasPermission(['OPERATOR'], 'batch.manage')).toBe(true);
    expect(hasPermission(['OPERATOR'], 'invoice.issue')).toBe(false);
    expect(isFloorOnlyRole(['OPERATOR', 'QC_INSPECTOR'])).toBe(true);
    expect(isFloorOnlyRole(['OPERATOR', 'SUPERVISOR'])).toBe(false);
  });
});
