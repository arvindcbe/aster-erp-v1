import { z } from 'zod';

export const e164PhoneSchema = z
  .string()
  .regex(/^\+[1-9][0-9]{7,14}$/, 'Phone must be in E.164 format (e.g. +919876543210)');

export const gstinSchema = z
  .string()
  .regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'Invalid GSTIN format');

export const stateCodeSchema = z
  .string()
  .regex(/^[0-9]{2}$/, 'State code must be 2 digits');

export const currencySchema = z
  .string()
  .regex(/^[A-Z]{3}$/, 'Currency must be 3 uppercase ISO letters');

export const weightKgPositiveSchema = z
  .string()
  .regex(/^\d{1,9}(\.\d{1,3})?$/, 'Weight must be a positive decimal with up to 3 decimals')
  .refine((val) => Number(val) > 0, 'Weight must be greater than zero');

export const publicCodeSchema = z
  .string()
  .regex(/^[0-9A-HJKMNP-TV-Z]{10,16}$/, 'Invalid public code');

export const channelSchema = z.enum(['PRIMARY', 'SECONDARY']);
export type Channel = z.infer<typeof channelSchema>;

export const roleSchema = z.enum([
  'OWNER',
  'ADMIN',
  'ACCOUNTS',
  'SUPERVISOR',
  'INWARD_CLERK',
  'COUNTER_CASHIER',
  'OPERATOR',
  'QC_INSPECTOR',
  'DISPATCH',
  'VIEWER',
]);
export type Role = z.infer<typeof roleSchema>;

export const tenantSlugSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{2,39}$/, 'Slug must be 3–40 lowercase alphanumeric/hyphen characters');

export const uuidSchema = z.string().uuid();
