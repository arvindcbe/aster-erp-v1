export type TenancyEvent =
  | { type: 'tenancy.staff_invited'; invitationId: string; roles: string[] }
  | { type: 'tenancy.membership_updated'; membershipId: string; roles: string[] }
  | { type: 'tenancy.integration_saved'; integrationId: string; kind: string; provider: string };
