export type OrgRole =
  | 'organization_owner'
  | 'manager'
  | 'warden'
  | 'kitchen_staff'
  | 'resident'
  | 'guardian';

export type EffectiveRole = 'platform_super_admin' | OrgRole;

export type Capability =
  | 'org:read'
  | 'org:create'
  | 'org:update'
  | 'branch:read'
  | 'branch:create'
  | 'branch:update'
  | 'membership:read'
  | 'membership:manage'
  | 'membership:revoke'
  | 'user:toggle_active'
  | 'file:read'
  | 'file:upload'
  | 'file:delete'
  | 'notification:read'
  | 'notification:send'
  | 'audit:read'
  | 'security:verify'
  | 'ops:restricted_resident_data'
  | 'property:read'
  | 'property:manage'
  | 'bed:allocate'
  | 'inventory:manage'
  | 'admission:read'
  | 'admission:manage'
  | 'resident:read'
  | 'resident:manage'
  | 'guardian_link:manage'
  | 'guardian:portal_read'
  | 'finance:read'
  | 'finance:manage'
  | 'payment:record'
  | 'expense:read'
  | 'expense:manage'
  | 'finance:guardian_read'
  | 'kitchen:read'
  | 'kitchen:menu_manage'
  | 'kitchen:stock_read'
  | 'kitchen:stock_manage'
  | 'kitchen:dietary_read'
  | 'kitchen:dietary_manage'
  | 'attendance:read'
  | 'attendance:manage'
  | 'movement:read'
  | 'movement:manage'
  | 'leave:read'
  | 'leave:request'
  | 'leave:approve'
  | 'notice:read'
  | 'notice:manage'
  | 'maintenance:read'
  | 'maintenance:manage'
  | 'report:read'
  | 'report:export';

export interface RoleDefinition {
  role: EffectiveRole;
  label: string;
  scope: 'platform' | 'organization' | 'branch' | 'self' | 'linked_billing';
  summary: string;
  capabilities: Capability[];
  explicitlyDenied: string[];
}

export const ROLE_DEFINITIONS: Record<EffectiveRole, RoleDefinition> = {
  platform_super_admin: {
    role: 'platform_super_admin',
    label: 'Platform Super Admin',
    scope: 'platform',
    summary: 'Global platform governance across all organizations, onboarding, and security audits.',
    capabilities: [
      'org:read',
      'org:create',
      'org:update',
      'branch:read',
      'branch:create',
      'branch:update',
      'membership:read',
      'membership:manage',
      'membership:revoke',
      'user:toggle_active',
      'file:read',
      'file:upload',
      'file:delete',
      'notification:read',
      'notification:send',
      'audit:read',
      'security:verify',
      'ops:restricted_resident_data',
      'property:read',
      'property:manage',
      'bed:allocate',
      'inventory:manage',
      'admission:read',
      'admission:manage',
      'resident:read',
      'resident:manage',
      'guardian_link:manage',
      'finance:read',
      'finance:manage',
      'payment:record',
      'expense:read',
      'expense:manage',
      'kitchen:read',
      'kitchen:menu_manage',
      'kitchen:stock_read',
      'kitchen:stock_manage',
      'kitchen:dietary_read',
      'kitchen:dietary_manage',
      'attendance:read',
      'attendance:manage',
      'movement:read',
      'movement:manage',
      'leave:read',
      'leave:request',
      'leave:approve',
      'notice:read',
      'notice:manage',
      'maintenance:read',
      'maintenance:manage',
      'report:read',
      'report:export',
    ],
    explicitlyDenied: [],
  },
  organization_owner: {
    role: 'organization_owner',
    label: 'Organization Owner',
    scope: 'organization',
    summary: 'Full operational and administrative authority strictly inside their own organization.',
    capabilities: [
      'org:read',
      'org:update',
      'branch:read',
      'branch:create',
      'branch:update',
      'membership:read',
      'membership:manage',
      'membership:revoke',
      'user:toggle_active',
      'file:read',
      'file:upload',
      'file:delete',
      'notification:read',
      'notification:send',
      'audit:read',
      'security:verify',
      'ops:restricted_resident_data',
      'property:read',
      'property:manage',
      'bed:allocate',
      'inventory:manage',
      'admission:read',
      'admission:manage',
      'resident:read',
      'resident:manage',
      'guardian_link:manage',
      'finance:read',
      'finance:manage',
      'payment:record',
      'expense:read',
      'expense:manage',
      'kitchen:read',
      'kitchen:menu_manage',
      'kitchen:stock_read',
      'kitchen:stock_manage',
      'kitchen:dietary_read',
      'kitchen:dietary_manage',
      'attendance:read',
      'attendance:manage',
      'movement:read',
      'movement:manage',
      'leave:read',
      'leave:request',
      'leave:approve',
      'notice:read',
      'notice:manage',
      'maintenance:read',
      'maintenance:manage',
      'report:read',
      'report:export',
    ],
    explicitlyDenied: ['Cross-organization access', 'Creating unrelated organizations'],
  },
  manager: {
    role: 'manager',
    label: 'Manager',
    scope: 'branch',
    summary: 'Branch-level operational manager restricted to explicitly assigned branches.',
    capabilities: [
      'org:read',
      'branch:read',
      'branch:update',
      'membership:read',
      'membership:manage',
      'file:read',
      'file:upload',
      'notification:read',
      'notification:send',
      'audit:read',
      'ops:restricted_resident_data',
      'property:read',
      'property:manage',
      'bed:allocate',
      'inventory:manage',
      'admission:read',
      'admission:manage',
      'resident:read',
      'resident:manage',
      'guardian_link:manage',
      'finance:read',
      'finance:manage',
      'payment:record',
      'expense:read',
      'expense:manage',
      'kitchen:read',
      'kitchen:menu_manage',
      'kitchen:stock_read',
      'kitchen:stock_manage',
      'kitchen:dietary_read',
      'kitchen:dietary_manage',
      'attendance:read',
      'attendance:manage',
      'movement:read',
      'movement:manage',
      'leave:read',
      'leave:request',
      'leave:approve',
      'notice:read',
      'notice:manage',
      'maintenance:read',
      'maintenance:manage',
      'report:read',
      'report:export',
    ],
    explicitlyDenied: [
      'Unassigned branches',
      'Creating new branches',
      'Assigning Organization Owner role',
      'Deactivating global user accounts',
    ],
  },
  warden: {
    role: 'warden',
    label: 'Warden',
    scope: 'branch',
    summary: 'Frontline residential supervision restricted to assigned branches.',
    capabilities: [
      'org:read',
      'branch:read',
      'membership:read',
      'file:read',
      'file:upload',
      'notification:read',
      'notification:send',
      'ops:restricted_resident_data',
      'property:read',
      'bed:allocate',
      'inventory:manage',
      'admission:read',
      'admission:manage',
      'resident:read',
      'resident:manage',
      'finance:read',
      'payment:record',
      'kitchen:read',
      'kitchen:dietary_read',
      'kitchen:stock_read',
      'attendance:read',
      'attendance:manage',
      'movement:read',
      'movement:manage',
      'leave:read',
      'leave:request',
      'leave:approve',
      'notice:read',
      'notice:manage',
      'maintenance:read',
      'maintenance:manage',
      'report:read',
    ],
    explicitlyDenied: [
      'Unassigned branches',
      'Organization configuration',
      'Pricing category edits',
      'Invoice voiding, manual adjustments & expense ledger',
      'Guardian link governance',
      'Role grants or revocations',
      'Organization-wide audit logs',
    ],
  },
  kitchen_staff: {
    role: 'kitchen_staff',
    label: 'Kitchen Staff',
    scope: 'branch',
    summary: 'Meal schedules, menus, dietary headcounts, and manual pantry stock restricted to assigned branches.',
    capabilities: [
      'org:read',
      'branch:read',
      'file:read',
      'notification:read',
      'notification:send',
      'property:read',
      'kitchen:read',
      'kitchen:menu_manage',
      'kitchen:stock_read',
      'kitchen:stock_manage',
      'kitchen:dietary_read',
      'kitchen:dietary_manage',
      'notice:read',
      'maintenance:read',
    ],
    explicitlyDenied: [
      'Unassigned branches',
      'Resident attendance, gate movement & leave logs',
      'Resident billing, invoices & financial ledger',
      'Admissions, resident KYC & bed allocation',
      'Bed allocation & pricing configuration',
      'Resident identity files',
      'Memberships & RBAC management',
      'Audit logs',
    ],
  },
  resident: {
    role: 'resident',
    label: 'Resident',
    scope: 'self',
    summary: 'Self-service access strictly to personal profile, documents, billing, dietary choices, attendance, movements, and leave requests.',
    capabilities: [
      'org:read',
      'branch:read',
      'file:read',
      'file:upload',
      'notification:read',
      'property:read',
      'admission:read',
      'resident:read',
      'finance:read',
      'kitchen:read',
      'kitchen:dietary_read',
      'kitchen:dietary_manage',
      'attendance:read',
      'movement:read',
      'leave:read',
      'leave:request',
      'notice:read',
    ],
    explicitlyDenied: [
      'Submitting staff facility maintenance or grievance tickets',
      'Executive reports & CSV ledger exports',
      'Other residents records, attendance, movement, dietary notes & invoices',
      'Approving leave requests or marking roll-call attendance',
      'Kitchen pantry stock & movement ledger',
      'Operating expenses & staff ledgers',
      'Approving admissions or transfers',
      'Bed allocation & room edits',
      'Staff management',
      'Organization audit logs',
      'Broadcasting notifications',
    ],
  },
  guardian: {
    role: 'guardian',
    label: 'Guardian',
    scope: 'linked_billing',
    summary: 'Strictly bounded visibility limited to explicitly linked resident billing & stay summary only.',
    capabilities: [
      'org:read',
      'branch:read',
      'file:read',
      'notification:read',
      'guardian:portal_read',
      'finance:guardian_read',
    ],
    explicitlyDenied: [
      'Unlinked residents, operating expenses & hostel directories',
      'Resident attendance records (HARD BLOCK)',
      'Entry/exit movement register (HARD BLOCK)',
      'Temporary leave records (HARD BLOCK)',
      'Meal attendance, dietary & kitchen records (HARD BLOCK)',
      'Internal operational logs, bed rosters & staff directories',
    ],
  },
};

export const ORG_ROLES: OrgRole[] = [
  'organization_owner',
  'manager',
  'warden',
  'kitchen_staff',
  'resident',
  'guardian',
];

export const BRANCH_SCOPED_ROLES: ReadonlySet<OrgRole> = new Set([
  'manager',
  'warden',
  'kitchen_staff',
  'resident',
  'guardian',
]);

export const GUARDIAN_BLOCKED_DOMAINS = [
  'attendance',
  'movement_register',
  'leave_records',
  'meal_attendance',
] as const;

export function roleHasCapability(role: EffectiveRole, capability: Capability): boolean {
  return ROLE_DEFINITIONS[role].capabilities.includes(capability);
}

export function formatRoleLabel(role: EffectiveRole | string): string {
  if (role in ROLE_DEFINITIONS) {
    return ROLE_DEFINITIONS[role as EffectiveRole].label;
  }
  return role
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}
