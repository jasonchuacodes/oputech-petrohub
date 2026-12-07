// Per-tenant deactivation details now live on TenantAccess.deactivation
// (see modules/tenant-access/schemas/tenant-access.schema.ts).
export enum UserDeactivationReason {
  RESIGN = 'resign',
  TERMINATED = 'terminated',
  OTHER = 'other',
}
