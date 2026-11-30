export type Role = 'owner' | 'manager' | 'staff' | 'customer';
export type Permission =
  | 'ownBooking'
  | 'orders'
  | 'delivery'
  | 'approvals'
  | 'slots'
  | 'catalogue'
  | 'reports'
  | 'staff'
  | 'relay';

const grants: Record<Permission, readonly Role[]> = {
  ownBooking: ['customer', 'owner', 'manager', 'staff'],
  orders: ['owner', 'manager', 'staff'],
  delivery: ['owner', 'manager', 'staff'],
  approvals: ['owner', 'manager'],
  slots: ['owner', 'manager'],
  catalogue: ['owner', 'manager'],
  reports: ['owner', 'manager'],
  staff: ['owner'],
  relay: ['owner', 'manager'],
};

export function allowed(role: Role, action: Permission): boolean {
  return grants[action].includes(role);
}
