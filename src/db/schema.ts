import crypto from 'node:crypto';
import { relations, sql } from 'drizzle-orm';
import {
  boolean,
  char,
  datetime,
  decimal,
  foreignKey,
  index,
  int,
  json,
  mysqlEnum,
  mysqlTable,
  text,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';

// Shared timestamp helpers using UTC DATETIME(3) to avoid MySQL 2038 TIMESTAMP limits
const utcCreatedAt = () =>
  datetime('created_at', { mode: 'date', fsp: 3 })
    .default(sql`CURRENT_TIMESTAMP(3)`)
    .notNull();

const utcUpdatedAt = () =>
  datetime('updated_at', { mode: 'date', fsp: 3 })
    .default(sql`CURRENT_TIMESTAMP(3)`)
    .$onUpdateFn(() => new Date())
    .notNull();

// ============================================================================
// PHASE 1 — MULTI-TENANT CORE & GOVERNANCE (USERS, ORGS, BRANCHES, ROLES)
// ============================================================================
export const orgStatusValues = ['active', 'suspended', 'archived'] as const;
export const branchStatusValues = ['active', 'inactive', 'archived'] as const;
export const orgRoleValues = [
  'organization_owner',
  'manager',
  'warden',
  'kitchen_staff',
  'resident',
  'guardian',
] as const;
export const membershipStatusValues = ['active', 'suspended', 'revoked'] as const;
export const fileCategoryValues = [
  'identity_document',
  'admission_record',
  'billing_document',
  'policy_document',
  'branch_operation',
] as const;
export const fileVisibilityValues = [
  'org_admin',
  'branch_staff',
  'resident_private',
  'guardian_billing',
] as const;
export const notificationCategoryValues = [
  'system',
  'security',
  'governance',
  'billing',
  'operations',
] as const;
export const notificationPriorityValues = ['low', 'normal', 'high', 'urgent'] as const;
export const auditOutcomeValues = ['allowed', 'denied', 'error'] as const;

export const users = mysqlTable(
  'users',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    uid: varchar('uid', { length: 191 }).notNull().unique(),
    email: varchar('email', { length: 191 }).notNull().unique(),
    fullName: text('full_name').notNull(),
    phone: varchar('phone', { length: 64 }),
    avatarUrl: text('avatar_url'),
    isPlatformSuperAdmin: boolean('is_platform_super_admin').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    tokenRevokedAfter: datetime('token_revoked_after', { mode: 'date', fsp: 3 }),
    lastLoginAt: datetime('last_login_at', { mode: 'date', fsp: 3 }),
    createdAt: utcCreatedAt(),
    updatedAt: utcUpdatedAt(),
  },
  (table) => [index('users_active_idx').on(table.isActive)]
);

export const organizations = mysqlTable(
  'organizations',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    name: varchar('name', { length: 191 }).notNull(),
    slug: varchar('slug', { length: 128 }).notNull().unique(),
    legalName: varchar('legal_name', { length: 191 }),
    contactEmail: varchar('contact_email', { length: 191 }),
    contactPhone: varchar('contact_phone', { length: 64 }),
    timezone: varchar('timezone', { length: 64 }).notNull().default('Asia/Kathmandu'),
    status: mysqlEnum('status', orgStatusValues).notNull().default('active'),
    createdByUserId: char('created_by_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: utcCreatedAt(),
    updatedAt: utcUpdatedAt(),
  },
  (table) => [
    index('organizations_status_idx').on(table.status),
    index('organizations_created_at_idx').on(table.createdAt),
  ]
);

export const branches = mysqlTable(
  'branches',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    name: varchar('name', { length: 191 }).notNull(),
    code: varchar('code', { length: 64 }).notNull(),
    address: text('address'),
    city: varchar('city', { length: 128 }),
    country: varchar('country', { length: 64 }).notNull().default('Nepal'),
    phone: varchar('phone', { length: 64 }),
    status: mysqlEnum('status', branchStatusValues).notNull().default('active'),
    createdByUserId: char('created_by_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: utcCreatedAt(),
    updatedAt: utcUpdatedAt(),
  },
  (table) => [
    uniqueIndex('branches_org_code_uq').on(table.organizationId, table.code),
    index('branches_org_status_idx').on(table.organizationId, table.status),
    index('branches_org_created_idx').on(table.organizationId, table.createdAt),
  ]
);

export const organizationMemberships = mysqlTable(
  'organization_memberships',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    userId: char('user_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    role: mysqlEnum('role', orgRoleValues).notNull(),
    status: mysqlEnum('status', membershipStatusValues).notNull().default('active'),
    grantedByUserId: char('granted_by_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    revokedAt: datetime('revoked_at', { mode: 'date', fsp: 3 }),
    createdAt: utcCreatedAt(),
    updatedAt: utcUpdatedAt(),
  },
  (table) => [
    uniqueIndex('org_memberships_org_user_uq').on(table.organizationId, table.userId),
    index('org_memberships_org_role_idx').on(table.organizationId, table.role),
    index('org_memberships_user_status_idx').on(table.userId, table.status),
  ]
);

export const membershipBranchScopes = mysqlTable(
  'membership_branch_scopes',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    membershipId: char('membership_id', { length: 36 }).notNull(),
    branchId: char('branch_id', { length: 36 })
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    grantedByUserId: char('granted_by_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: utcCreatedAt(),
  },
  (table) => [
    foreignKey({
      name: 'mbs_membership_id_fk',
      columns: [table.membershipId],
      foreignColumns: [organizationMemberships.id],
    }).onDelete('cascade'),
    uniqueIndex('membership_branch_scopes_uq').on(table.membershipId, table.branchId),
    index('membership_branch_scopes_org_branch_idx').on(table.organizationId, table.branchId),
  ]
);

export const secureFiles = mysqlTable(
  'secure_files',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 }).references(() => branches.id, {
      onDelete: 'set null',
    }),
    uploadedByUserId: char('uploaded_by_user_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    subjectUserId: char('subject_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    originalName: varchar('original_name', { length: 255 }).notNull(),
    mimeType: varchar('mime_type', { length: 128 }).notNull(),
    sizeBytes: int('size_bytes').notNull(),
    storageKey: varchar('storage_key', { length: 191 }).notNull().unique(),
    category: mysqlEnum('category', fileCategoryValues).notNull().default('identity_document'),
    visibilityScope: mysqlEnum('visibility_scope', fileVisibilityValues)
      .notNull()
      .default('branch_staff'),
    isArchived: boolean('is_archived').notNull().default(false),
    createdAt: utcCreatedAt(),
  },
  (table) => [
    index('secure_files_org_branch_idx').on(table.organizationId, table.branchId),
    index('secure_files_org_created_idx').on(table.organizationId, table.createdAt),
    index('secure_files_subject_idx').on(table.subjectUserId),
  ]
);

export const notifications = mysqlTable(
  'notifications',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 }).references(() => branches.id, {
      onDelete: 'set null',
    }),
    recipientUserId: char('recipient_user_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    senderUserId: char('sender_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    category: mysqlEnum('category', notificationCategoryValues).notNull().default('system'),
    priority: mysqlEnum('priority', notificationPriorityValues).notNull().default('normal'),
    title: text('title').notNull(),
    message: text('message').notNull(),
    readAt: datetime('read_at', { mode: 'date', fsp: 3 }),
    createdAt: utcCreatedAt(),
  },
  (table) => [
    index('notifications_recipient_created_idx').on(table.recipientUserId, table.createdAt),
    index('notifications_org_branch_idx').on(table.organizationId, table.branchId),
  ]
);

export const auditLogs = mysqlTable(
  'audit_logs',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 }).references(() => organizations.id, {
      onDelete: 'set null',
    }),
    branchId: char('branch_id', { length: 36 }).references(() => branches.id, {
      onDelete: 'set null',
    }),
    actorUserId: char('actor_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    actorEmail: varchar('actor_email', { length: 191 }),
    actorRole: varchar('actor_role', { length: 64 }).notNull(),
    action: varchar('action', { length: 128 }).notNull(),
    resourceType: varchar('resource_type', { length: 64 }).notNull(),
    resourceId: varchar('resource_id', { length: 128 }),
    outcome: mysqlEnum('outcome', auditOutcomeValues).notNull().default('allowed'),
    ipAddress: varchar('ip_address', { length: 64 }),
    userAgent: text('user_agent'),
    metadata: json('metadata')
      .$type<Record<string, unknown>>()
      .$defaultFn(() => ({}))
      .notNull(),
    createdAt: utcCreatedAt(),
  },
  (table) => [
    index('audit_logs_org_created_idx').on(table.organizationId, table.createdAt),
    index('audit_logs_actor_created_idx').on(table.actorUserId, table.createdAt),
    index('audit_logs_action_outcome_idx').on(table.action, table.outcome),
  ]
);

export const organizationsRelations = relations(organizations, ({ many }) => ({
  branches: many(branches),
  memberships: many(organizationMemberships),
  files: many(secureFiles),
  notifications: many(notifications),
  auditLogs: many(auditLogs),
}));

export const branchesRelations = relations(branches, ({ one, many }) => ({
  organization: one(organizations, {
    fields: [branches.organizationId],
    references: [organizations.id],
  }),
  branchScopes: many(membershipBranchScopes),
  files: many(secureFiles),
}));

export const usersRelations = relations(users, ({ many }) => ({
  memberships: many(organizationMemberships),
  notifications: many(notifications),
}));

export const organizationMembershipsRelations = relations(
  organizationMemberships,
  ({ one, many }) => ({
    organization: one(organizations, {
      fields: [organizationMemberships.organizationId],
      references: [organizations.id],
    }),
    user: one(users, {
      fields: [organizationMemberships.userId],
      references: [users.id],
    }),
    branchScopes: many(membershipBranchScopes),
  })
);

export const membershipBranchScopesRelations = relations(
  membershipBranchScopes,
  ({ one }) => ({
    membership: one(organizationMemberships, {
      fields: [membershipBranchScopes.membershipId],
      references: [organizationMemberships.id],
    }),
    branch: one(branches, {
      fields: [membershipBranchScopes.branchId],
      references: [branches.id],
    }),
  })
);

// ============================================================================
// PHASE 2 — HOSTEL SETUP (BUILDINGS, FLOORS, ROOMS, BEDS, PRICING, INVENTORY)
// ============================================================================
export const genderPolicyValues = ['mixed', 'male_only', 'female_only'] as const;
export const buildingStatusValues = ['active', 'maintenance', 'archived'] as const;
export const roomStatusValues = ['active', 'maintenance', 'inactive'] as const;
export const bedStatusValues = [
  'available',
  'reserved',
  'occupied',
  'maintenance',
  'out_of_service',
] as const;
export const bedAllocationStatusValues = ['active', 'released'] as const;
export const assetConditionValues = ['new', 'good', 'fair', 'damaged', 'retired'] as const;

export const accommodationCategories = mysqlTable(
  'accommodation_categories',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 }).references(() => branches.id, {
      onDelete: 'restrict',
    }),
    name: varchar('name', { length: 128 }).notNull(),
    code: varchar('code', { length: 64 }).notNull(),
    defaultCapacity: int('default_capacity').notNull().default(1),
    monthlyRent: decimal('monthly_rent', { precision: 12, scale: 2 }).notNull(),
    securityDeposit: decimal('security_deposit', { precision: 12, scale: 2 })
      .notNull()
      .default('0.00'),
    admissionFee: decimal('admission_fee', { precision: 12, scale: 2 })
      .notNull()
      .default('0.00'),
    currency: varchar('currency', { length: 16 }).notNull().default('NPR'),
    amenities: json('amenities')
      .$type<string[]>()
      .$defaultFn(() => [])
      .notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdByUserId: char('created_by_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: utcCreatedAt(),
    updatedAt: utcUpdatedAt(),
  },
  (table) => [
    uniqueIndex('accom_cat_org_code_uq').on(table.organizationId, table.code),
    index('accom_cat_org_branch_idx').on(table.organizationId, table.branchId),
  ]
);

export const buildings = mysqlTable(
  'buildings',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 })
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    name: varchar('name', { length: 128 }).notNull(),
    code: varchar('code', { length: 64 }).notNull(),
    genderPolicy: mysqlEnum('gender_policy', genderPolicyValues).notNull().default('mixed'),
    totalFloors: int('total_floors').notNull().default(1),
    addressNotes: text('address_notes'),
    status: mysqlEnum('status', buildingStatusValues).notNull().default('active'),
    createdByUserId: char('created_by_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: utcCreatedAt(),
    updatedAt: utcUpdatedAt(),
  },
  (table) => [
    uniqueIndex('buildings_branch_code_uq').on(table.branchId, table.code),
    index('buildings_org_branch_idx').on(table.organizationId, table.branchId),
  ]
);

export const floors = mysqlTable(
  'floors',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 })
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    buildingId: char('building_id', { length: 36 })
      .notNull()
      .references(() => buildings.id, { onDelete: 'restrict' }),
    floorNumber: int('floor_number').notNull(),
    label: varchar('label', { length: 64 }).notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: utcCreatedAt(),
    updatedAt: utcUpdatedAt(),
  },
  (table) => [
    uniqueIndex('floors_building_number_uq').on(table.buildingId, table.floorNumber),
    index('floors_org_branch_idx').on(table.organizationId, table.branchId),
  ]
);

export const rooms = mysqlTable(
  'rooms',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 })
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    buildingId: char('building_id', { length: 36 })
      .notNull()
      .references(() => buildings.id, { onDelete: 'restrict' }),
    floorId: char('floor_id', { length: 36 })
      .notNull()
      .references(() => floors.id, { onDelete: 'restrict' }),
    categoryId: char('category_id', { length: 36 })
      .notNull()
      .references(() => accommodationCategories.id, { onDelete: 'restrict' }),
    roomNumber: varchar('room_number', { length: 64 }).notNull(),
    capacity: int('capacity').notNull(),
    monthlyRentOverride: decimal('monthly_rent_override', { precision: 12, scale: 2 }),
    status: mysqlEnum('status', roomStatusValues).notNull().default('active'),
    notes: text('notes'),
    createdByUserId: char('created_by_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: utcCreatedAt(),
    updatedAt: utcUpdatedAt(),
  },
  (table) => [
    uniqueIndex('rooms_building_number_uq').on(table.buildingId, table.roomNumber),
    index('rooms_org_branch_idx').on(table.organizationId, table.branchId),
    index('rooms_floor_idx').on(table.floorId),
  ]
);

export const beds = mysqlTable(
  'beds',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 })
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    roomId: char('room_id', { length: 36 })
      .notNull()
      .references(() => rooms.id, { onDelete: 'restrict' }),
    bedCode: varchar('bed_code', { length: 64 }).notNull(),
    monthlyRentOverride: decimal('monthly_rent_override', { precision: 12, scale: 2 }),
    status: mysqlEnum('status', bedStatusValues).notNull().default('available'),
    currentOccupantUserId: char('current_occupant_user_id', { length: 36 }).references(
      () => users.id,
      { onDelete: 'set null' }
    ),
    occupiedAt: datetime('occupied_at', { mode: 'date', fsp: 3 }),
    notes: text('notes'),
    createdAt: utcCreatedAt(),
    updatedAt: utcUpdatedAt(),
  },
  (table) => [
    uniqueIndex('beds_room_code_uq').on(table.roomId, table.bedCode),
    index('beds_org_branch_status_idx').on(table.organizationId, table.branchId, table.status),
    index('beds_room_idx').on(table.roomId),
  ]
);

export const bedAllocations = mysqlTable(
  'bed_allocations',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 })
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    bedId: char('bed_id', { length: 36 })
      .notNull()
      .references(() => beds.id, { onDelete: 'restrict' }),
    roomId: char('room_id', { length: 36 })
      .notNull()
      .references(() => rooms.id, { onDelete: 'restrict' }),
    residentUserId: char('resident_user_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    allocatedByUserId: char('allocated_by_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    status: mysqlEnum('status', bedAllocationStatusValues).notNull().default('active'),
    // Non-null while active, set to NULL on release: InnoDB allows multiple NULLs while preventing double-booking
    activeBedLock: char('active_bed_lock', { length: 36 }).unique(),
    activeResidentLock: varchar('active_resident_lock', { length: 128 }).unique(),
    effectiveMonthlyRent: decimal('effective_monthly_rent', {
      precision: 12,
      scale: 2,
    }).notNull(),
    startedAt: datetime('started_at', { mode: 'date', fsp: 3 })
      .default(sql`CURRENT_TIMESTAMP(3)`)
      .notNull(),
    releasedAt: datetime('released_at', { mode: 'date', fsp: 3 }),
    releaseReason: text('release_reason'),
  },
  (table) => [
    index('bed_allocations_org_branch_idx').on(table.organizationId, table.branchId),
    index('bed_allocations_bed_status_idx').on(table.bedId, table.status),
  ]
);

export const propertyInventoryItems = mysqlTable(
  'property_inventory_items',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 })
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    buildingId: char('building_id', { length: 36 }).references(() => buildings.id, {
      onDelete: 'set null',
    }),
    roomId: char('room_id', { length: 36 }).references(() => rooms.id, { onDelete: 'set null' }),
    assetTag: varchar('asset_tag', { length: 64 }).notNull(),
    name: varchar('name', { length: 191 }).notNull(),
    category: varchar('category', { length: 64 }).notNull(),
    quantity: int('quantity').notNull().default(1),
    unitCost: decimal('unit_cost', { precision: 12, scale: 2 }).notNull().default('0.00'),
    condition: mysqlEnum('condition', assetConditionValues).notNull().default('good'),
    notes: text('notes'),
    updatedByUserId: char('updated_by_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: utcCreatedAt(),
    updatedAt: utcUpdatedAt(),
  },
  (table) => [
    uniqueIndex('prop_inv_org_tag_uq').on(table.organizationId, table.assetTag),
    index('prop_inv_org_branch_idx').on(table.organizationId, table.branchId),
    index('prop_inv_room_idx').on(table.roomId),
  ]
);

// ============================================================================
// PHASE 3 — ADMISSION LIFECYCLE (APPLICATIONS, RESIDENTS, GUARDIANS, EVENTS)
// ============================================================================
export const admissionStatusValues = [
  'submitted',
  'under_review',
  'approved',
  'checked_in',
  'rejected',
  'withdrawn',
  'checked_out',
] as const;
export const kycStatusValues = ['pending', 'verified', 'rejected'] as const;
export const residentStatusValues = [
  'onboarding',
  'active',
  'notice_period',
  'checked_out',
] as const;
export const guardianLinkStatusValues = ['active', 'revoked'] as const;
export const lifecycleEventTypeValues = [
  'application_submitted',
  'kyc_updated',
  'application_approved',
  'application_rejected',
  'application_withdrawn',
  'checked_in',
  'bed_transferred',
  'notice_recorded',
  'checked_out',
  'guardian_linked',
  'guardian_revoked',
] as const;

export const admissionApplications = mysqlTable(
  'admission_applications',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 })
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    applicationCode: varchar('application_code', { length: 64 }).notNull(),
    applicantUserId: char('applicant_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    applicantName: varchar('applicant_name', { length: 191 }).notNull(),
    applicantEmail: varchar('applicant_email', { length: 191 }).notNull(),
    applicantPhone: varchar('applicant_phone', { length: 64 }),
    gender: varchar('gender', { length: 32 }).notNull().default('unspecified'),
    institutionOrEmployer: varchar('institution_or_employer', { length: 191 }),
    emergencyContactName: varchar('emergency_contact_name', { length: 191 }).notNull(),
    emergencyContactPhone: varchar('emergency_contact_phone', { length: 64 }).notNull(),
    preferredCategoryId: char('preferred_category_id', { length: 36 }),
    plannedMoveInDate: varchar('planned_move_in_date', { length: 32 }).notNull(),
    agreedMonthlyRent: decimal('agreed_monthly_rent', { precision: 12, scale: 2 }).notNull(),
    securityDeposit: decimal('security_deposit', { precision: 12, scale: 2 })
      .notNull()
      .default('0.00'),
    admissionFee: decimal('admission_fee', { precision: 12, scale: 2 })
      .notNull()
      .default('0.00'),
    currency: varchar('currency', { length: 16 }).notNull().default('NPR'),
    kycDocumentType: varchar('kyc_document_type', { length: 64 }),
    kycDocumentRef: varchar('kyc_document_ref', { length: 128 }),
    kycFileId: char('kyc_file_id', { length: 36 }).references(() => secureFiles.id, {
      onDelete: 'set null',
    }),
    kycStatus: mysqlEnum('kyc_status', kycStatusValues).notNull().default('pending'),
    kycVerifiedByUserId: char('kyc_verified_by_user_id', { length: 36 }).references(
      () => users.id,
      { onDelete: 'set null' }
    ),
    kycVerifiedAt: datetime('kyc_verified_at', { mode: 'date', fsp: 3 }),
    status: mysqlEnum('status', admissionStatusValues).notNull().default('submitted'),
    reviewNotes: text('review_notes'),
    reviewedByUserId: char('reviewed_by_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    reviewedAt: datetime('reviewed_at', { mode: 'date', fsp: 3 }),
    checkedInAt: datetime('checked_in_at', { mode: 'date', fsp: 3 }),
    checkedInBedId: char('checked_in_bed_id', { length: 36 }).references(() => beds.id, {
      onDelete: 'set null',
    }),
    createdByUserId: char('created_by_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: utcCreatedAt(),
    updatedAt: utcUpdatedAt(),
  },
  (table) => [
    foreignKey({
      name: 'adm_app_pref_cat_id_fk',
      columns: [table.preferredCategoryId],
      foreignColumns: [accommodationCategories.id],
    }).onDelete('set null'),
    uniqueIndex('adm_app_org_code_uq').on(table.organizationId, table.applicationCode),
    index('adm_app_org_branch_status_idx').on(table.organizationId, table.branchId, table.status),
    index('adm_app_email_idx').on(table.organizationId, table.applicantEmail),
  ]
);

export const residentProfiles = mysqlTable(
  'resident_profiles',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 })
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    userId: char('user_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    residentCode: varchar('resident_code', { length: 64 }).notNull(),
    admissionApplicationId: char('admission_application_id', { length: 36 }),
    status: mysqlEnum('status', residentStatusValues).notNull().default('onboarding'),
    gender: varchar('gender', { length: 32 }).notNull().default('unspecified'),
    institutionOrEmployer: varchar('institution_or_employer', { length: 191 }),
    emergencyContactName: varchar('emergency_contact_name', { length: 191 }).notNull(),
    emergencyContactPhone: varchar('emergency_contact_phone', { length: 64 }).notNull(),
    idDocumentType: varchar('id_document_type', { length: 64 }),
    idDocumentRef: varchar('id_document_ref', { length: 128 }),
    kycStatus: mysqlEnum('kyc_status', kycStatusValues).notNull().default('pending'),
    kycFileId: char('kyc_file_id', { length: 36 }).references(() => secureFiles.id, {
      onDelete: 'set null',
    }),
    checkInDate: datetime('check_in_date', { mode: 'date', fsp: 3 }),
    noticeDate: datetime('notice_date', { mode: 'date', fsp: 3 }),
    expectedCheckOutDate: varchar('expected_check_out_date', { length: 32 }),
    checkedOutAt: datetime('checked_out_at', { mode: 'date', fsp: 3 }),
    agreedMonthlyRent: decimal('agreed_monthly_rent', { precision: 12, scale: 2 })
      .notNull()
      .default('0.00'),
    securityDepositHeld: decimal('security_deposit_held', { precision: 12, scale: 2 })
      .notNull()
      .default('0.00'),
    depositRefundedAmount: decimal('deposit_refunded_amount', { precision: 12, scale: 2 }),
    manualDeductionAmount: decimal('manual_deduction_amount', { precision: 12, scale: 2 }),
    currency: varchar('currency', { length: 16 }).notNull().default('NPR'),
    checkOutNotes: text('check_out_notes'),
    createdAt: utcCreatedAt(),
    updatedAt: utcUpdatedAt(),
  },
  (table) => [
    foreignKey({
      name: 'res_prof_adm_app_id_fk',
      columns: [table.admissionApplicationId],
      foreignColumns: [admissionApplications.id],
    }).onDelete('set null'),
    uniqueIndex('res_prof_org_user_uq').on(table.organizationId, table.userId),
    uniqueIndex('res_prof_org_code_uq').on(table.organizationId, table.residentCode),
    index('res_prof_org_branch_status_idx').on(table.organizationId, table.branchId, table.status),
  ]
);

export const residentGuardianLinks = mysqlTable(
  'resident_guardian_links',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 })
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    residentUserId: char('resident_user_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    guardianUserId: char('guardian_user_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    relationshipType: varchar('relationship_type', { length: 64 }).notNull(),
    isPrimary: boolean('is_primary').notNull().default(true),
    status: mysqlEnum('status', guardianLinkStatusValues).notNull().default('active'),
    linkedByUserId: char('linked_by_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    revokedByUserId: char('revoked_by_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    revokedAt: datetime('revoked_at', { mode: 'date', fsp: 3 }),
    notes: text('notes'),
    createdAt: utcCreatedAt(),
    updatedAt: utcUpdatedAt(),
  },
  (table) => [
    uniqueIndex('res_guard_org_pair_uq').on(
      table.organizationId,
      table.residentUserId,
      table.guardianUserId
    ),
    index('res_guard_guardian_idx').on(table.organizationId, table.guardianUserId, table.status),
    index('res_guard_resident_idx').on(table.organizationId, table.residentUserId, table.status),
  ]
);

export const residentLifecycleEvents = mysqlTable(
  'resident_lifecycle_events',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 })
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    residentUserId: char('resident_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    admissionApplicationId: char('admission_application_id', { length: 36 }),
    eventType: mysqlEnum('event_type', lifecycleEventTypeValues).notNull(),
    actorUserId: char('actor_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    actorEmail: varchar('actor_email', { length: 191 }),
    summary: text('summary').notNull(),
    metadata: json('metadata')
      .$type<Record<string, unknown>>()
      .$defaultFn(() => ({}))
      .notNull(),
    createdAt: utcCreatedAt(),
  },
  (table) => [
    foreignKey({
      name: 'res_life_adm_app_id_fk',
      columns: [table.admissionApplicationId],
      foreignColumns: [admissionApplications.id],
    }).onDelete('set null'),
    index('res_life_org_created_idx').on(table.organizationId, table.createdAt),
    index('res_life_resident_idx').on(table.organizationId, table.residentUserId),
  ]
);

// ============================================================================
// PHASE 4 — FINANCIAL OPERATIONS (INVOICES, ADJUSTMENTS, PAYMENTS, EXPENSES)
// ============================================================================
export const invoiceTypeValues = [
  'monthly_rent',
  'admission_fee',
  'security_deposit',
  'utility',
  'other',
] as const;
export const invoiceStatusValues = ['unpaid', 'partial', 'paid', 'void'] as const;
export const adjustmentTypeValues = [
  'manual_charge',
  'manual_discount',
  'manual_credit',
] as const;
export const paymentMethodValues = [
  'cash',
  'bank_transfer',
  'esewa',
  'khalti',
  'fonepay',
  'card',
  'cheque',
] as const;
export const expenseCategoryValues = [
  'utilities',
  'maintenance',
  'kitchen_supplies',
  'staff_salary',
  'rent_lease',
  'housekeeping',
  'security',
  'internet',
  'other',
] as const;
export const expenseStatusValues = ['recorded', 'approved', 'voided'] as const;

export const invoices = mysqlTable(
  'invoices',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 })
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    invoiceNumber: varchar('invoice_number', { length: 64 }).notNull(),
    residentProfileId: char('resident_profile_id', { length: 36 }).notNull(),
    residentUserId: char('resident_user_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    invoiceType: mysqlEnum('invoice_type', invoiceTypeValues).notNull().default('monthly_rent'),
    billingMonth: varchar('billing_month', { length: 32 }),
    // Non-null for active monthly_rent invoices; cleared to NULL when voided -> DB-level idempotency
    monthlyRentLock: varchar('monthly_rent_lock', { length: 128 }).unique(),
    issueDate: varchar('issue_date', { length: 32 }).notNull(),
    dueDate: varchar('due_date', { length: 32 }).notNull(),
    currency: varchar('currency', { length: 16 }).notNull().default('NPR'),
    baseAmount: decimal('base_amount', { precision: 12, scale: 2 }).notNull(),
    adjustmentAmount: decimal('adjustment_amount', { precision: 12, scale: 2 })
      .notNull()
      .default('0.00'),
    totalAmount: decimal('total_amount', { precision: 12, scale: 2 }).notNull(),
    paidAmount: decimal('paid_amount', { precision: 12, scale: 2 }).notNull().default('0.00'),
    balanceDue: decimal('balance_due', { precision: 12, scale: 2 }).notNull(),
    status: mysqlEnum('status', invoiceStatusValues).notNull().default('unpaid'),
    notes: text('notes'),
    voidedAt: datetime('voided_at', { mode: 'date', fsp: 3 }),
    voidReason: text('void_reason'),
    createdByUserId: char('created_by_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: utcCreatedAt(),
    updatedAt: utcUpdatedAt(),
  },
  (table) => [
    uniqueIndex('invoices_org_number_uq').on(table.organizationId, table.invoiceNumber),
    index('invoices_org_branch_status_idx').on(table.organizationId, table.branchId, table.status),
    index('invoices_resident_idx').on(table.organizationId, table.residentUserId),
    index('invoices_billing_month_idx').on(table.organizationId, table.billingMonth),
  ]
);

export const invoiceAdjustments = mysqlTable(
  'invoice_adjustments',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 })
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    invoiceId: char('invoice_id', { length: 36 })
      .notNull()
      .references(() => invoices.id, { onDelete: 'restrict' }),
    adjustmentType: mysqlEnum('adjustment_type', adjustmentTypeValues).notNull(),
    amount: decimal('amount', { precision: 12, scale: 2 }).notNull(),
    signedDelta: decimal('signed_delta', { precision: 12, scale: 2 }).notNull(),
    reason: text('reason').notNull(),
    createdByUserId: char('created_by_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    createdByEmail: varchar('created_by_email', { length: 191 }),
    createdAt: utcCreatedAt(),
  },
  (table) => [
    index('inv_adj_invoice_idx').on(table.invoiceId),
    index('inv_adj_org_idx').on(table.organizationId, table.createdAt),
  ]
);

export const payments = mysqlTable(
  'payments',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 })
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    invoiceId: char('invoice_id', { length: 36 })
      .notNull()
      .references(() => invoices.id, { onDelete: 'restrict' }),
    residentUserId: char('resident_user_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    receiptNumber: varchar('receipt_number', { length: 64 }).notNull(),
    amount: decimal('amount', { precision: 12, scale: 2 }).notNull(),
    currency: varchar('currency', { length: 16 }).notNull().default('NPR'),
    paymentMethod: mysqlEnum('payment_method', paymentMethodValues).notNull().default('cash'),
    referenceNumber: varchar('reference_number', { length: 128 }),
    paidAt: datetime('paid_at', { mode: 'date', fsp: 3 })
      .default(sql`CURRENT_TIMESTAMP(3)`)
      .notNull(),
    notes: text('notes'),
    recordedByUserId: char('recorded_by_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    recordedByEmail: varchar('recorded_by_email', { length: 191 }),
    createdAt: utcCreatedAt(),
  },
  (table) => [
    uniqueIndex('payments_org_receipt_uq').on(table.organizationId, table.receiptNumber),
    index('payments_org_branch_idx').on(table.organizationId, table.branchId, table.paidAt),
    index('payments_invoice_idx').on(table.invoiceId),
    index('payments_resident_idx').on(table.organizationId, table.residentUserId),
  ]
);

export const expenses = mysqlTable(
  'expenses',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 })
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    expenseCode: varchar('expense_code', { length: 64 }).notNull(),
    category: mysqlEnum('category', expenseCategoryValues).notNull().default('other'),
    title: varchar('title', { length: 191 }).notNull(),
    vendorName: varchar('vendor_name', { length: 191 }),
    amount: decimal('amount', { precision: 12, scale: 2 }).notNull(),
    currency: varchar('currency', { length: 16 }).notNull().default('NPR'),
    expenseDate: varchar('expense_date', { length: 32 }).notNull(),
    paymentMethod: mysqlEnum('payment_method', paymentMethodValues).notNull().default('cash'),
    receiptFileId: char('receipt_file_id', { length: 36 }).references(() => secureFiles.id, {
      onDelete: 'set null',
    }),
    status: mysqlEnum('status', expenseStatusValues).notNull().default('recorded'),
    notes: text('notes'),
    recordedByUserId: char('recorded_by_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    recordedByEmail: varchar('recorded_by_email', { length: 191 }),
    createdAt: utcCreatedAt(),
    updatedAt: utcUpdatedAt(),
  },
  (table) => [
    uniqueIndex('expenses_org_code_uq').on(table.organizationId, table.expenseCode),
    index('expenses_org_branch_date_idx').on(
      table.organizationId,
      table.branchId,
      table.expenseDate
    ),
    index('expenses_category_idx').on(table.organizationId, table.category),
  ]
);

// ============================================================================
// PHASE 5 — KITCHEN & MEAL OPERATIONS (SCHEDULES, MENUS, DIETARY, MANUAL STOCK)
// ============================================================================
export const mealTypeValues = ['breakfast', 'lunch', 'snacks', 'dinner'] as const;
export const dietaryTypeValues = [
  'standard',
  'vegetarian',
  'vegan',
  'halal',
  'jain',
  'gluten_free',
  'custom',
] as const;
export const mealPreferenceDecisionValues = ['opted_in', 'skipped'] as const;
export const kitchenStockCategoryValues = [
  'grains_pulses',
  'vegetables_fruits',
  'dairy_eggs',
  'spices_oil',
  'meat_protein',
  'beverages',
  'fuel_packaging',
  'other',
] as const;
export const kitchenStockMovementTypeValues = [
  'restock_in',
  'manual_consumption_out',
  'wastage_out',
  'audit_adjustment',
] as const;

export const mealSchedules = mysqlTable(
  'meal_schedules',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 })
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    mealType: mysqlEnum('meal_type', mealTypeValues).notNull(),
    startTime: varchar('start_time', { length: 32 }).notNull(),
    endTime: varchar('end_time', { length: 32 }).notNull(),
    cutoffMinutesBefore: int('cutoff_minutes_before').notNull().default(60),
    isActive: boolean('is_active').notNull().default(true),
    notes: text('notes'),
    updatedByUserId: char('updated_by_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: utcCreatedAt(),
    updatedAt: utcUpdatedAt(),
  },
  (table) => [
    uniqueIndex('meal_schedules_branch_type_uq').on(table.branchId, table.mealType),
    index('meal_schedules_org_branch_idx').on(table.organizationId, table.branchId),
  ]
);

export const mealMenuPlans = mysqlTable(
  'meal_menu_plans',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 })
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    menuDate: varchar('menu_date', { length: 32 }).notNull(),
    mealType: mysqlEnum('meal_type', mealTypeValues).notNull(),
    title: varchar('title', { length: 191 }).notNull(),
    description: text('description'),
    dietaryTags: varchar('dietary_tags', { length: 191 }).notNull().default('standard'),
    isVegetarian: boolean('is_vegetarian').notNull().default(true),
    isSpecial: boolean('is_special').notNull().default(false),
    notes: text('notes'),
    createdByUserId: char('created_by_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: utcCreatedAt(),
    updatedAt: utcUpdatedAt(),
  },
  (table) => [
    uniqueIndex('meal_menu_branch_date_type_uq').on(
      table.branchId,
      table.menuDate,
      table.mealType
    ),
    index('meal_menu_org_date_idx').on(table.organizationId, table.menuDate),
  ]
);

export const residentDietaryPreferences = mysqlTable(
  'resident_dietary_preferences',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 })
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    residentProfileId: char('resident_profile_id', { length: 36 }).notNull(),
    residentUserId: char('resident_user_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    dietaryType: mysqlEnum('dietary_type', dietaryTypeValues).notNull().default('standard'),
    allergies: text('allergies'),
    specialNotes: text('special_notes'),
    defaultOptIn: boolean('default_opt_in').notNull().default(true),
    updatedByUserId: char('updated_by_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: utcCreatedAt(),
    updatedAt: utcUpdatedAt(),
  },
  (table) => [
    foreignKey({
      name: 'res_diet_profile_id_fk',
      columns: [table.residentProfileId],
      foreignColumns: [residentProfiles.id],
    }).onDelete('restrict'),
    uniqueIndex('res_dietary_org_user_uq').on(table.organizationId, table.residentUserId),
    index('res_dietary_org_branch_idx').on(table.organizationId, table.branchId),
  ]
);

export const mealOptOuts = mysqlTable(
  'meal_opt_outs',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 })
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    residentUserId: char('resident_user_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    mealDate: varchar('meal_date', { length: 32 }).notNull(),
    mealType: mysqlEnum('meal_type', mealTypeValues).notNull(),
    decision: mysqlEnum('decision', mealPreferenceDecisionValues).notNull().default('opted_in'),
    reason: text('reason'),
    createdAt: utcCreatedAt(),
    updatedAt: utcUpdatedAt(),
  },
  (table) => [
    uniqueIndex('meal_opt_outs_user_date_type_uq').on(
      table.organizationId,
      table.residentUserId,
      table.mealDate,
      table.mealType
    ),
    index('meal_opt_outs_branch_date_idx').on(
      table.organizationId,
      table.branchId,
      table.mealDate
    ),
  ]
);

export const kitchenStockItems = mysqlTable(
  'kitchen_stock_items',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 })
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    itemCode: varchar('item_code', { length: 64 }).notNull(),
    name: varchar('name', { length: 191 }).notNull(),
    category: mysqlEnum('category', kitchenStockCategoryValues).notNull().default('other'),
    unit: varchar('unit', { length: 32 }).notNull().default('kg'),
    quantityOnHand: decimal('quantity_on_hand', { precision: 12, scale: 3 })
      .notNull()
      .default('0.000'),
    reorderLevel: decimal('reorder_level', { precision: 12, scale: 3 })
      .notNull()
      .default('5.000'),
    lastUnitCost: decimal('last_unit_cost', { precision: 12, scale: 2 })
      .notNull()
      .default('0.00'),
    currency: varchar('currency', { length: 16 }).notNull().default('NPR'),
    storageLocation: varchar('storage_location', { length: 128 }),
    notes: text('notes'),
    createdAt: utcCreatedAt(),
    updatedAt: utcUpdatedAt(),
  },
  (table) => [
    uniqueIndex('kitchen_stock_org_code_uq').on(table.organizationId, table.itemCode),
    index('kitchen_stock_org_branch_idx').on(table.organizationId, table.branchId),
  ]
);

export const kitchenStockMovements = mysqlTable(
  'kitchen_stock_movements',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 })
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    stockItemId: char('stock_item_id', { length: 36 })
      .notNull()
      .references(() => kitchenStockItems.id, { onDelete: 'restrict' }),
    movementType: mysqlEnum('movement_type', kitchenStockMovementTypeValues).notNull(),
    quantityDelta: decimal('quantity_delta', { precision: 12, scale: 3 }).notNull(),
    balanceAfter: decimal('balance_after', { precision: 12, scale: 3 }).notNull(),
    unitCost: decimal('unit_cost', { precision: 12, scale: 2 }),
    reason: text('reason').notNull(),
    recordedByUserId: char('recorded_by_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    recordedByEmail: varchar('recorded_by_email', { length: 191 }),
    createdAt: utcCreatedAt(),
  },
  (table) => [
    index('kitchen_mov_item_idx').on(table.stockItemId, table.createdAt),
    index('kitchen_mov_org_branch_idx').on(table.organizationId, table.branchId, table.createdAt),
  ]
);

// ============================================================================
// PHASE 6 — RESIDENT ATTENDANCE, MOVEMENT REGISTER & LEAVE MANAGEMENT
// ============================================================================
export const attendanceSessionValues = ['morning', 'night_roll_call'] as const;
export const attendanceStatusValues = [
  'present',
  'absent',
  'late',
  'on_approved_leave',
] as const;
export const movementStatusValues = ['out', 'returned'] as const;
export const leaveTypeValues = [
  'home_visit',
  'medical',
  'academic_official',
  'personal',
  'emergency',
] as const;
export const leaveStatusValues = [
  'pending',
  'approved',
  'rejected',
  'cancelled',
  'completed',
] as const;

export const residentLeaveRequests = mysqlTable(
  'resident_leave_requests',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 })
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    residentProfileId: char('resident_profile_id', { length: 36 }).notNull(),
    residentUserId: char('resident_user_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    leaveCode: varchar('leave_code', { length: 64 }).notNull(),
    leaveType: mysqlEnum('leave_type', leaveTypeValues).notNull().default('home_visit'),
    startDate: varchar('start_date', { length: 32 }).notNull(),
    endDate: varchar('end_date', { length: 32 }).notNull(),
    destination: varchar('destination', { length: 191 }).notNull(),
    reason: text('reason').notNull(),
    status: mysqlEnum('status', leaveStatusValues).notNull().default('pending'),
    reviewedByUserId: char('reviewed_by_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    reviewedByEmail: varchar('reviewed_by_email', { length: 191 }),
    reviewedAt: datetime('reviewed_at', { mode: 'date', fsp: 3 }),
    reviewNotes: text('review_notes'),
    createdAt: utcCreatedAt(),
    updatedAt: utcUpdatedAt(),
  },
  (table) => [
    foreignKey({
      name: 'res_leave_profile_id_fk',
      columns: [table.residentProfileId],
      foreignColumns: [residentProfiles.id],
    }).onDelete('restrict'),
    uniqueIndex('res_leave_org_code_uq').on(table.organizationId, table.leaveCode),
    index('res_leave_org_branch_status_idx').on(
      table.organizationId,
      table.branchId,
      table.status
    ),
    index('res_leave_resident_idx').on(table.organizationId, table.residentUserId),
  ]
);

export const attendanceRecords = mysqlTable(
  'attendance_records',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 })
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    residentProfileId: char('resident_profile_id', { length: 36 }).notNull(),
    residentUserId: char('resident_user_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    attendanceDate: varchar('attendance_date', { length: 32 }).notNull(),
    session: mysqlEnum('session', attendanceSessionValues).notNull().default('night_roll_call'),
    status: mysqlEnum('status', attendanceStatusValues).notNull().default('present'),
    remarks: text('remarks'),
    recordedByUserId: char('recorded_by_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    recordedByEmail: varchar('recorded_by_email', { length: 191 }),
    createdAt: utcCreatedAt(),
    updatedAt: utcUpdatedAt(),
  },
  (table) => [
    uniqueIndex('attendance_org_res_date_sess_uq').on(
      table.organizationId,
      table.residentUserId,
      table.attendanceDate,
      table.session
    ),
    index('attendance_org_branch_date_idx').on(
      table.organizationId,
      table.branchId,
      table.attendanceDate
    ),
  ]
);

export const residentMovementLogs = mysqlTable(
  'resident_movement_logs',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 })
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    residentProfileId: char('resident_profile_id', { length: 36 }).notNull(),
    residentUserId: char('resident_user_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    leaveRequestId: char('leave_request_id', { length: 36 }),
    destination: varchar('destination', { length: 191 }).notNull(),
    purpose: text('purpose').notNull(),
    status: mysqlEnum('status', movementStatusValues).notNull().default('out'),
    departedAt: datetime('departed_at', { mode: 'date', fsp: 3 })
      .default(sql`CURRENT_TIMESTAMP(3)`)
      .notNull(),
    expectedReturnAt: datetime('expected_return_at', { mode: 'date', fsp: 3 }).notNull(),
    returnedAt: datetime('returned_at', { mode: 'date', fsp: 3 }),
    loggedOutByUserId: char('logged_out_by_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    loggedOutByEmail: varchar('logged_out_by_email', { length: 191 }),
    loggedInByUserId: char('logged_in_by_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    loggedInByEmail: varchar('logged_in_by_email', { length: 191 }),
    notes: text('notes'),
    createdAt: utcCreatedAt(),
    updatedAt: utcUpdatedAt(),
  },
  (table) => [
    foreignKey({
      name: 'res_move_profile_id_fk',
      columns: [table.residentProfileId],
      foreignColumns: [residentProfiles.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'res_move_leave_req_id_fk',
      columns: [table.leaveRequestId],
      foreignColumns: [residentLeaveRequests.id],
    }).onDelete('set null'),
    index('movement_org_branch_status_idx').on(
      table.organizationId,
      table.branchId,
      table.status
    ),
    index('movement_org_res_idx').on(table.organizationId, table.residentUserId),
  ]
);

// ============================================================================
// PHASE 7 — HOSTEL NOTICES & STAFF FACILITY MAINTENANCE WORK ORDERS
// ============================================================================
export const noticeAudienceValues = [
  'all_branch_members',
  'residents_only',
  'staff_only',
] as const;
export const noticePriorityValues = ['normal', 'important', 'urgent'] as const;
export const maintenanceCategoryValues = [
  'electrical',
  'plumbing',
  'furniture',
  'appliance',
  'internet_wifi',
  'sanitation',
  'security_lock',
  'other',
] as const;
export const maintenanceSeverityValues = ['low', 'medium', 'high', 'critical'] as const;
export const maintenanceStatusValues = ['open', 'in_progress', 'resolved', 'cancelled'] as const;

export const hostelNotices = mysqlTable(
  'hostel_notices',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 }).references(() => branches.id, {
      onDelete: 'set null',
    }),
    title: varchar('title', { length: 255 }).notNull(),
    content: text('content').notNull(),
    audience: mysqlEnum('audience', noticeAudienceValues).notNull().default('all_branch_members'),
    priority: mysqlEnum('priority', noticePriorityValues).notNull().default('normal'),
    isPinned: boolean('is_pinned').notNull().default(false),
    expiresOn: varchar('expires_on', { length: 32 }),
    isArchived: boolean('is_archived').notNull().default(false),
    publishedByUserId: char('published_by_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    publishedByEmail: varchar('published_by_email', { length: 191 }),
    createdAt: utcCreatedAt(),
    updatedAt: utcUpdatedAt(),
  },
  (table) => [
    index('notices_org_branch_idx').on(table.organizationId, table.branchId, table.createdAt),
    index('notices_org_audience_idx').on(table.organizationId, table.audience, table.isArchived),
  ]
);

export const facilityMaintenanceLogs = mysqlTable(
  'facility_maintenance_logs',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 })
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    buildingId: char('building_id', { length: 36 }).references(() => buildings.id, {
      onDelete: 'set null',
    }),
    roomId: char('room_id', { length: 36 }).references(() => rooms.id, { onDelete: 'set null' }),
    bedId: char('bed_id', { length: 36 }).references(() => beds.id, { onDelete: 'set null' }),
    assetItemId: char('asset_item_id', { length: 36 }),
    workOrderCode: varchar('work_order_code', { length: 64 }).notNull(),
    category: mysqlEnum('category', maintenanceCategoryValues).notNull().default('other'),
    severity: mysqlEnum('severity', maintenanceSeverityValues).notNull().default('medium'),
    title: varchar('title', { length: 255 }).notNull(),
    description: text('description').notNull(),
    status: mysqlEnum('status', maintenanceStatusValues).notNull().default('open'),
    estimatedCost: decimal('estimated_cost', { precision: 12, scale: 2 })
      .notNull()
      .default('0.00'),
    actualCost: decimal('actual_cost', { precision: 12, scale: 2 }),
    currency: varchar('currency', { length: 16 }).notNull().default('NPR'),
    assignedToName: varchar('assigned_to_name', { length: 128 }),
    reportedByUserId: char('reported_by_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    reportedByEmail: varchar('reported_by_email', { length: 191 }),
    resolvedByUserId: char('resolved_by_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    resolvedAt: datetime('resolved_at', { mode: 'date', fsp: 3 }),
    resolutionNotes: text('resolution_notes'),
    createdAt: utcCreatedAt(),
    updatedAt: utcUpdatedAt(),
  },
  (table) => [
    foreignKey({
      name: 'fac_maint_asset_item_id_fk',
      columns: [table.assetItemId],
      foreignColumns: [propertyInventoryItems.id],
    }).onDelete('set null'),
    uniqueIndex('maint_org_code_uq').on(table.organizationId, table.workOrderCode),
    index('maint_org_branch_status_idx').on(table.organizationId, table.branchId, table.status),
  ]
);

// ============================================================================
// PHASE 11: UNIFIED WEB + MOBILE SERVICES (BANK PROOFS, FACILITIES, LAUNDRY, SOS)
// ============================================================================
export const paymentProofStatusValues = [
  'pending_verification',
  'approved',
  'rejected',
] as const;
export const facilitySlotStatusValues = ['active', 'inactive'] as const;
export const facilityReservationStatusValues = ['reserved', 'cancelled'] as const;
export const laundryOrderStatusValues = [
  'requested',
  'picked_up',
  'washing',
  'ready',
  'delivered',
  'cancelled',
] as const;
export const sosCategoryValues = ['medical', 'fire', 'security_threat', 'other'] as const;
export const sosStatusValues = ['open', 'acknowledged', 'resolved'] as const;

export const paymentProofSubmissions = mysqlTable(
  'payment_proof_submissions',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 })
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    invoiceId: char('invoice_id', { length: 36 })
      .notNull()
      .references(() => invoices.id, { onDelete: 'restrict' }),
    residentUserId: char('resident_user_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    submittedByUserId: char('submitted_by_user_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    payerLabel: varchar('payer_label', { length: 128 }).notNull(),
    referenceId: varchar('reference_id', { length: 128 }).notNull(),
    amount: decimal('amount', { precision: 12, scale: 2 }).notNull(),
    currency: varchar('currency', { length: 16 }).notNull().default('NPR'),
    secureFileId: char('secure_file_id', { length: 36 }).references(() => secureFiles.id, {
      onDelete: 'set null',
    }),
    status: mysqlEnum('status', paymentProofStatusValues)
      .notNull()
      .default('pending_verification'),
    rejectionReason: text('rejection_reason'),
    reviewedByUserId: char('reviewed_by_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    reviewedAt: datetime('reviewed_at', { mode: 'date', fsp: 3 }),
    paymentId: char('payment_id', { length: 36 }).references(() => payments.id, {
      onDelete: 'set null',
    }),
    createdAt: utcCreatedAt(),
    updatedAt: utcUpdatedAt(),
  },
  (table) => [
    index('pay_proofs_org_branch_status_idx').on(
      table.organizationId,
      table.branchId,
      table.status
    ),
    index('pay_proofs_invoice_idx').on(table.invoiceId),
    index('pay_proofs_resident_idx').on(table.organizationId, table.residentUserId),
  ]
);

export const facilitySlots = mysqlTable(
  'facility_slots',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 })
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    facilityName: varchar('facility_name', { length: 128 }).notNull(),
    slotDate: varchar('slot_date', { length: 32 }).notNull(),
    timeRange: varchar('time_range', { length: 64 }).notNull(),
    capacity: int('capacity').notNull().default(1),
    cancellableUntilIso: varchar('cancellable_until_iso', { length: 64 }),
    status: mysqlEnum('status', facilitySlotStatusValues).notNull().default('active'),
    createdByUserId: char('created_by_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: utcCreatedAt(),
    updatedAt: utcUpdatedAt(),
  },
  (table) => [
    index('fac_slots_org_branch_date_idx').on(
      table.organizationId,
      table.branchId,
      table.slotDate
    ),
  ]
);

export const facilityReservations = mysqlTable(
  'facility_reservations',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 })
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    slotId: char('slot_id', { length: 36 })
      .notNull()
      .references(() => facilitySlots.id, { onDelete: 'restrict' }),
    residentUserId: char('resident_user_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    status: mysqlEnum('status', facilityReservationStatusValues).notNull().default('reserved'),
    reservedAt: datetime('reserved_at', { mode: 'date', fsp: 3 })
      .default(sql`CURRENT_TIMESTAMP(3)`)
      .notNull(),
    cancelledAt: datetime('cancelled_at', { mode: 'date', fsp: 3 }),
    activeUserSlotLock: varchar('active_user_slot_lock', { length: 128 }).unique(),
  },
  (table) => [
    index('fac_res_slot_status_idx').on(table.slotId, table.status),
    index('fac_res_user_idx').on(table.organizationId, table.residentUserId),
  ]
);

export const laundryVendors = mysqlTable(
  'laundry_vendors',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 })
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    name: varchar('name', { length: 128 }).notNull(),
    location: varchar('location', { length: 191 }).notNull(),
    turnaroundLabel: varchar('turnaround_label', { length: 64 }).notNull().default('24 Hours'),
    rating: decimal('rating', { precision: 3, scale: 1 }).notNull().default('4.5'),
    perKgRate: decimal('per_kg_rate', { precision: 12, scale: 2 }).notNull(),
    heavyItemRate: decimal('heavy_item_rate', { precision: 12, scale: 2 }).notNull(),
    currency: varchar('currency', { length: 16 }).notNull().default('NPR'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: utcCreatedAt(),
    updatedAt: utcUpdatedAt(),
  },
  (table) => [
    index('laundry_vendors_org_branch_idx').on(table.organizationId, table.branchId, table.isActive),
  ]
);

export const laundryOrders = mysqlTable(
  'laundry_orders',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 })
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    vendorId: char('vendor_id', { length: 36 })
      .notNull()
      .references(() => laundryVendors.id, { onDelete: 'restrict' }),
    residentUserId: char('resident_user_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    orderedByUserId: char('ordered_by_user_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    orderCode: varchar('order_code', { length: 64 }).notNull(),
    washKg: int('wash_kg').notNull().default(0),
    jacketCount: int('jacket_count').notNull().default(0),
    totalAmount: decimal('total_amount', { precision: 12, scale: 2 }).notNull(),
    currency: varchar('currency', { length: 16 }).notNull().default('NPR'),
    payerIdentity: varchar('payer_identity', { length: 64 }).notNull(),
    pickupHandover: varchar('pickup_handover', { length: 128 }).notNull(),
    status: mysqlEnum('status', laundryOrderStatusValues).notNull().default('requested'),
    createdAt: utcCreatedAt(),
    updatedAt: utcUpdatedAt(),
  },
  (table) => [
    uniqueIndex('laundry_orders_org_code_uq').on(table.organizationId, table.orderCode),
    index('laundry_orders_org_branch_idx').on(
      table.organizationId,
      table.branchId,
      table.status
    ),
    index('laundry_orders_resident_idx').on(table.organizationId, table.residentUserId),
  ]
);

export const sosAlerts = mysqlTable(
  'sos_alerts',
  {
    id: char('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: char('organization_id', { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: char('branch_id', { length: 36 })
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    triggeredByUserId: char('triggered_by_user_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    residentUserId: char('resident_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    category: mysqlEnum('category', sosCategoryValues).notNull(),
    notes: text('notes'),
    status: mysqlEnum('status', sosStatusValues).notNull().default('open'),
    acknowledgedByUserId: char('acknowledged_by_user_id', { length: 36 }).references(
      () => users.id,
      { onDelete: 'set null' }
    ),
    acknowledgedAt: datetime('acknowledged_at', { mode: 'date', fsp: 3 }),
    resolvedByUserId: char('resolved_by_user_id', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    resolvedAt: datetime('resolved_at', { mode: 'date', fsp: 3 }),
    createdAt: utcCreatedAt(),
    updatedAt: utcUpdatedAt(),
  },
  (table) => [
    index('sos_alerts_org_branch_status_idx').on(
      table.organizationId,
      table.branchId,
      table.status
    ),
    index('sos_alerts_user_idx').on(table.organizationId, table.triggeredByUserId),
  ]
);
