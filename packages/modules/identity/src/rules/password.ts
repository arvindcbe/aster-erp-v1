import { Algorithm, hash, verify } from '@node-rs/argon2';
import { ValidationError } from '@aster/core';

const COMMON_BREACHED_PASSWORDS = new Set([
  'password123',
  'password1234',
  '1234567890',
  'qwerty12345',
  'admin12345',
  'aster12345',
  'welcome123',
  'letmein1234',
  'iloveyou123',
  '1111111111',
]);

export function validatePasswordPolicy(password: string): void {
  if (password.length < 10) {
    throw new ValidationError('Password must be at least 10 characters long');
  }
  if (password.length > 128) {
    throw new ValidationError('Password must not exceed 128 characters');
  }
  if (COMMON_BREACHED_PASSWORDS.has(password.toLowerCase())) {
    throw new ValidationError('Password appears in a common breached-password list; choose another');
  }
}

export async function hashPassword(password: string): Promise<string> {
  validatePasswordPolicy(password);
  return hash(password, {
    algorithm: Algorithm.Argon2id,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  });
}

export async function verifyPassword(storedHash: string, password: string): Promise<boolean> {
  if (!password) return false;
  return verify(storedHash, password);
}
