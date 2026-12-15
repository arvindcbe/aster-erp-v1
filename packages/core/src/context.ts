import type { Role } from './validation.js';

export type ActorType = 'STAFF' | 'CUSTOMER' | 'SYSTEM' | 'WEBHOOK';

export type Permission =
  | 'tenant.users.manage'
  | 'tenant.integrations.manage'
  | 'tenant.license.manage'
  | 'audit.read'
  | 'customer.read'
  | 'customer.create'
  | 'customer.walkin.create'
  | 'customer.update'
  | 'rates.read'
  | 'rates.counter.read'
  | 'rates.manage'
  | 'inward.primary.read'
  | 'inward.primary.create'
  | 'inward.secondary.read'
  | 'inward.secondary.create'
  | 'batch.read'
  | 'batch.manage'
  | 'inspection.read'
  | 'inspection.create'
  | 'certificate.issue'
  | 'certificate.revoke'
  | 'ncr.disposition'
  | 'dispatch.create'
  | 'dispatch.pickup'
  | 'dispatch.regenerate'
  | 'invoice.issue'
  | 'invoice.cancel'
  | 'invoice.regenerate'
  | 'payment.record'
  | 'payment.refund'
  | 'cash_session.operate'
  | 'cash_session.approve_variance'
  | 'reports.financial.read'
  | 'reports.cash.own'
  | 'files.upload'
  | 'files.read';

const ALL_PERMISSIONS: Permission[] = [
  'tenant.users.manage',
  'tenant.integrations.manage',
  'tenant.license.manage',
  'audit.read',
  'customer.read',
  'customer.create',
  'customer.walkin.create',
  'customer.update',
  'rates.read',
  'rates.counter.read',
  'rates.manage',
  'inward.primary.read',
  'inward.primary.create',
  'inward.secondary.read',
  'inward.secondary.create',
  'batch.read',
  'batch.manage',
  'inspection.read',
  'inspection.create',
  'certificate.issue',
  'certificate.revoke',
  'ncr.disposition',
  'dispatch.create',
  'dispatch.pickup',
  'dispatch.regenerate',
  'invoice.issue',
  'invoice.cancel',
  'invoice.regenerate',
  'payment.record',
  'payment.refund',
  'cash_session.operate',
  'cash_session.approve_variance',
  'reports.financial.read',
  'reports.cash.own',
  'files.upload',
  'files.read',
];

export const ROLE_PERMISSIONS: Record<Role, ReadonlySet<Permission>> = {
  OWNER: new Set(ALL_PERMISSIONS),
  ADMIN: new Set(
    ALL_PERMISSIONS.filter((p) => p !== 'invoice.cancel' && p !== 'payment.refund'),
  ),
  ACCOUNTS: new Set([
    'customer.read',
    'customer.create',
    'customer.update',
    'rates.read',
    'rates.counter.read',
    'rates.manage',
    'invoice.issue',
    'invoice.cancel',
    'invoice.regenerate',
    'payment.record',
    'payment.refund',
    'reports.financial.read',
    'files.read',
  ]),
  SUPERVISOR: new Set([
    'customer.read',
    'customer.create',
    'customer.update',
    'rates.read',
    'rates.counter.read',
    'inward.primary.read',
    'inward.primary.create',
    'inward.secondary.read',
    'inward.secondary.create',
    'batch.read',
    'batch.manage',
    'inspection.read',
    'inspection.create',
    'certificate.issue',
    'certificate.revoke',
    'ncr.disposition',
    'dispatch.create',
    'dispatch.pickup',
    'dispatch.regenerate',
    'cash_session.approve_variance',
    'files.upload',
    'files.read',
  ]),
  INWARD_CLERK: new Set([
    'customer.read',
    'customer.create',
    'inward.primary.read',
    'inward.primary.create',
    'files.upload',
    'files.read',
  ]),
  COUNTER_CASHIER: new Set([
    'customer.read',
    'customer.walkin.create',
    'rates.counter.read',
    'inward.secondary.read',
    'inward.secondary.create',
    'dispatch.pickup',
    'payment.record',
    'cash_session.operate',
    'reports.cash.own',
    'files.upload',
    'files.read',
  ]),
  OPERATOR: new Set(['batch.read', 'batch.manage', 'files.upload', 'files.read']),
  QC_INSPECTOR: new Set([
    'inspection.read',
    'inspection.create',
    'certificate.issue',
    'files.upload',
    'files.read',
  ]),
  DISPATCH: new Set(['dispatch.create', 'files.upload', 'files.read']),
  VIEWER: new Set([
    'customer.read',
    'inward.primary.read',
    'inward.secondary.read',
    'batch.read',
    'inspection.read',
    'files.read',
  ]),
};

/**
 * Floor roles must never receive prices, rates, or balances in API responses.
 */
export function isFloorOnlyRole(roles: readonly Role[]): boolean {
  const nonFloor = roles.some(
    (r) => r !== 'OPERATOR' && r !== 'QC_INSPECTOR' && r !== 'DISPATCH',
  );
  return roles.length > 0 && !nonFloor;
}

export function hasPermission(roles: readonly Role[], permission: Permission): boolean {
  return roles.some((role) => ROLE_PERMISSIONS[role].has(permission));
}

export const MFA_REQUIRED_ROLES: ReadonlySet<Role> = new Set([
  'OWNER',
  'ADMIN',
  'ACCOUNTS',
]);

export function requiresMfa(roles: readonly Role[]): boolean {
  return roles.some((r) => MFA_REQUIRED_ROLES.has(r));
}

export interface TenantContext {
  tenantId: string;
  userId?: string;
  sessionId?: string;
  actorType: ActorType;
  roles: Role[];
  strongAuthAt?: Date | null;
  ip?: string;
  requestId: string;
}
