export type IdentityEvent =
  | { type: 'identity.user_logged_in'; userId: string; tenantId: string; authMethod: string }
  | { type: 'identity.mfa_enabled'; userId: string }
  | { type: 'identity.user_locked_out'; userId: string }
  | { type: 'identity.session_revoked'; sessionId: string; reason: string };
