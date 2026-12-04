import { relations } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const orgStatusEnum = pgEnum('org_status', ['active', 'suspended', 'archived']);
export const branchStatusEnum = pgEnum('branch_status', ['active', 'inactive', 'archived']);
export const orgRoleEnum = pgEnum('org_role', [
  'organization_owner',
  'manager',
  'warden',
  'kitchen_staff',
  'resident',
  'guardian',
]);
export const membershipStatusEnum = pgEnum('membership_status', [
  'active',
  'suspended',
  'revoked',
]);
export const fileCategoryEnum = pgEnum('file_category', [
  'identity_document',
  'admission_record',
  'billing_document',
  'policy_document',
  'branch_operation',
]);
export const fileVisibilityEnum = pgEnum('file_visibility', [
  'org_admin',
  'branch_staff',
  'resident_private',
  'guardian_billing',
]);
export const notificationCategoryEnum = pgEnum('notification_category', [
  'system',
  'security',
  'governance',
  'billing',
  'operations',
]);
export const notificationPriorityEnum = pgEnum('notification_priority', [
  'low',
  'normal',
  'high',
  'urgent',
]);
export const auditOutcomeEnum = pgEnum('audit_outcome', ['allowed', 'denied', 'error']);

export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    uid: text('uid').notNull().unique(),
    email: text('email').notNull().unique(),
    fullName: text('full_name').notNull(),
    phone: text('phone'),
    avatarUrl: text('avatar_url'),
    isPlatformSuperAdmin: boolean('is_platform_super_admin').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    tokenRevokedAfter: timestamp('token_revoked_after', { withTimezone: true }),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('users_active_idx').on(table.isActive),
  ]
);

export const organizations = pgTable(
  'organizations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: text('name').notNull(),
    slug: text('slug').notNull().unique(),
    legalName: text('legal_name'),
    contactEmail: text('contact_email'),
    contactPhone: text('contact_phone'),
    timezone: text('timezone').notNull().default('Asia/Kathmandu'),
    status: orgStatusEnum('status').notNull().default('active'),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('organizations_status_idx').on(table.status),
    index('organizations_created_at_idx').on(table.createdAt),
  ]
);

export const branches = pgTable(
  'branches',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    code: text('code').notNull(),
    address: text('address'),
    city: text('city'),
    country: text('country').notNull().default('Nepal'),
    phone: text('phone'),
    status: branchStatusEnum('status').notNull().default('active'),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('branches_org_code_uq').on(table.organizationId, table.code),
    index('branches_org_status_idx').on(table.organizationId, table.status),
    index('branches_org_created_idx').on(table.organizationId, table.createdAt),
  ]
);

export const organizationMemberships = pgTable(
  'organization_memberships',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    role: orgRoleEnum('role').notNull(),
    status: membershipStatusEnum('status').notNull().default('active'),
    grantedByUserId: uuid('granted_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('org_memberships_org_user_uq').on(table.organizationId, table.userId),
    index('org_memberships_org_role_idx').on(table.organizationId, table.role),
    index('org_memberships_user_status_idx').on(table.userId, table.status),
  ]
);

export const membershipBranchScopes = pgTable(
  'membership_branch_scopes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    membershipId: uuid('membership_id')
      .notNull()
      .references(() => organizationMemberships.id, { onDelete: 'cascade' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    grantedByUserId: uuid('granted_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('membership_branch_scopes_uq').on(table.membershipId, table.branchId),
    index('membership_branch_scopes_org_branch_idx').on(table.organizationId, table.branchId),
  ]
);

export const secureFiles = pgTable(
  'secure_files',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'set null' }),
    uploadedByUserId: uuid('uploaded_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    subjectUserId: uuid('subject_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    originalName: text('original_name').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    storageKey: text('storage_key').notNull().unique(),
    category: fileCategoryEnum('category').notNull().default('identity_document'),
    visibilityScope: fileVisibilityEnum('visibility_scope').notNull().default('branch_staff'),
    isArchived: boolean('is_archived').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('secure_files_org_branch_idx').on(table.organizationId, table.branchId),
    index('secure_files_org_created_idx').on(table.organizationId, table.createdAt),
    index('secure_files_subject_idx').on(table.subjectUserId),
  ]
);

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'set null' }),
    recipientUserId: uuid('recipient_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    senderUserId: uuid('sender_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    category: notificationCategoryEnum('category').notNull().default('system'),
    priority: notificationPriorityEnum('priority').notNull().default('normal'),
    title: text('title').notNull(),
    message: text('message').notNull(),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('notifications_recipient_created_idx').on(table.recipientUserId, table.createdAt),
    index('notifications_org_branch_idx').on(table.organizationId, table.branchId),
  ]
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id').references(() => organizations.id, {
      onDelete: 'set null',
    }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'set null' }),
    actorUserId: uuid('actor_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    actorEmail: text('actor_email'),
    actorRole: text('actor_role').notNull(),
    action: text('action').notNull(),
    resourceType: text('resource_type').notNull(),
    resourceId: text('resource_id'),
    outcome: auditOutcomeEnum('outcome').notNull().default('allowed'),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().default({}).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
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
export const genderPolicyEnum = pgEnum('gender_policy', ['mixed', 'male_only', 'female_only']);
export const buildingStatusEnum = pgEnum('building_status', ['active', 'maintenance', 'archived']);
export const roomStatusEnum = pgEnum('room_status', ['active', 'maintenance', 'inactive']);
export const bedStatusEnum = pgEnum('bed_status', [
  'available',
  'reserved',
  'occupied',
  'maintenance',
  'out_of_service',
]);
export const bedAllocationStatusEnum = pgEnum('bed_allocation_status', ['active', 'released']);
export const assetConditionEnum = pgEnum('asset_condition', [
  'new',
  'good',
  'fair',
  'damaged',
  'retired',
]);

export const accommodationCategories = pgTable(
  'accommodation_categories',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    code: text('code').notNull(),
    defaultCapacity: integer('default_capacity').notNull().default(1),
    monthlyRent: numeric('monthly_rent', { precision: 12, scale: 2 }).notNull(),
    securityDeposit: numeric('security_deposit', { precision: 12, scale: 2 })
      .notNull()
      .default('0.00'),
    admissionFee: numeric('admission_fee', { precision: 12, scale: 2 })
      .notNull()
      .default('0.00'),
    currency: text('currency').notNull().default('NPR'),
    amenities: jsonb('amenities').$type<string[]>().default([]).notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('accom_cat_org_code_uq').on(table.organizationId, table.code),
    index('accom_cat_org_branch_idx').on(table.organizationId, table.branchId),
  ]
);

export const buildings = pgTable(
  'buildings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    code: text('code').notNull(),
    genderPolicy: genderPolicyEnum('gender_policy').notNull().default('mixed'),
    totalFloors: integer('total_floors').notNull().default(1),
    addressNotes: text('address_notes'),
    status: buildingStatusEnum('status').notNull().default('active'),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('buildings_branch_code_uq').on(table.branchId, table.code),
    index('buildings_org_branch_idx').on(table.organizationId, table.branchId),
  ]
);

export const floors = pgTable(
  'floors',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    buildingId: uuid('building_id')
      .notNull()
      .references(() => buildings.id, { onDelete: 'restrict' }),
    floorNumber: integer('floor_number').notNull(),
    label: text('label').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('floors_building_number_uq').on(table.buildingId, table.floorNumber),
    index('floors_org_branch_idx').on(table.organizationId, table.branchId),
  ]
);

export const rooms = pgTable(
  'rooms',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    buildingId: uuid('building_id')
      .notNull()
      .references(() => buildings.id, { onDelete: 'restrict' }),
    floorId: uuid('floor_id')
      .notNull()
      .references(() => floors.id, { onDelete: 'restrict' }),
    categoryId: uuid('category_id')
      .notNull()
      .references(() => accommodationCategories.id, { onDelete: 'restrict' }),
    roomNumber: text('room_number').notNull(),
    capacity: integer('capacity').notNull(),
    monthlyRentOverride: numeric('monthly_rent_override', { precision: 12, scale: 2 }),
    status: roomStatusEnum('status').notNull().default('active'),
    notes: text('notes'),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('rooms_building_number_uq').on(table.buildingId, table.roomNumber),
    index('rooms_org_branch_idx').on(table.organizationId, table.branchId),
    index('rooms_floor_idx').on(table.floorId),
  ]
);

export const beds = pgTable(
  'beds',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    roomId: uuid('room_id')
      .notNull()
      .references(() => rooms.id, { onDelete: 'restrict' }),
    bedCode: text('bed_code').notNull(),
    monthlyRentOverride: numeric('monthly_rent_override', { precision: 12, scale: 2 }),
    status: bedStatusEnum('status').notNull().default('available'),
    currentOccupantUserId: uuid('current_occupant_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    occupiedAt: timestamp('occupied_at', { withTimezone: true }),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('beds_room_code_uq').on(table.roomId, table.bedCode),
    index('beds_org_branch_status_idx').on(table.organizationId, table.branchId, table.status),
    index('beds_room_idx').on(table.roomId),
  ]
);

export const bedAllocations = pgTable(
  'bed_allocations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    bedId: uuid('bed_id')
      .notNull()
      .references(() => beds.id, { onDelete: 'restrict' }),
    roomId: uuid('room_id')
      .notNull()
      .references(() => rooms.id, { onDelete: 'restrict' }),
    residentUserId: uuid('resident_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    allocatedByUserId: uuid('allocated_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    status: bedAllocationStatusEnum('status').notNull().default('active'),
    // Non-null while active, set to NULL on release: enforces database-level uniqueness against double-booking
    activeBedLock: uuid('active_bed_lock').unique(),
    activeResidentLock: text('active_resident_lock').unique(),
    effectiveMonthlyRent: numeric('effective_monthly_rent', {
      precision: 12,
      scale: 2,
    }).notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
    releasedAt: timestamp('released_at', { withTimezone: true }),
    releaseReason: text('release_reason'),
  },
  (table) => [
    index('bed_allocations_org_branch_idx').on(table.organizationId, table.branchId),
    index('bed_allocations_bed_status_idx').on(table.bedId, table.status),
  ]
);

export const propertyInventoryItems = pgTable(
  'property_inventory_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    buildingId: uuid('building_id').references(() => buildings.id, { onDelete: 'set null' }),
    roomId: uuid('room_id').references(() => rooms.id, { onDelete: 'set null' }),
    assetTag: text('asset_tag').notNull(),
    name: text('name').notNull(),
    category: text('category').notNull(),
    quantity: integer('quantity').notNull().default(1),
    unitCost: numeric('unit_cost', { precision: 12, scale: 2 }).notNull().default('0.00'),
    condition: assetConditionEnum('condition').notNull().default('good'),
    notes: text('notes'),
    updatedByUserId: uuid('updated_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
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
export const admissionStatusEnum = pgEnum('admission_status', [
  'submitted',
  'under_review',
  'approved',
  'checked_in',
  'rejected',
  'withdrawn',
  'checked_out',
]);
export const kycStatusEnum = pgEnum('kyc_status', ['pending', 'verified', 'rejected']);
export const residentStatusEnum = pgEnum('resident_status', [
  'onboarding',
  'active',
  'notice_period',
  'checked_out',
]);
export const guardianLinkStatusEnum = pgEnum('guardian_link_status', ['active', 'revoked']);
export const lifecycleEventTypeEnum = pgEnum('lifecycle_event_type', [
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
]);

export const admissionApplications = pgTable(
  'admission_applications',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    applicationCode: text('application_code').notNull(),
    applicantUserId: uuid('applicant_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    applicantName: text('applicant_name').notNull(),
    applicantEmail: text('applicant_email').notNull(),
    applicantPhone: text('applicant_phone'),
    gender: text('gender').notNull().default('unspecified'),
    institutionOrEmployer: text('institution_or_employer'),
    emergencyContactName: text('emergency_contact_name').notNull(),
    emergencyContactPhone: text('emergency_contact_phone').notNull(),
    preferredCategoryId: uuid('preferred_category_id').references(
      () => accommodationCategories.id,
      { onDelete: 'set null' }
    ),
    plannedMoveInDate: text('planned_move_in_date').notNull(),
    agreedMonthlyRent: numeric('agreed_monthly_rent', { precision: 12, scale: 2 }).notNull(),
    securityDeposit: numeric('security_deposit', { precision: 12, scale: 2 })
      .notNull()
      .default('0.00'),
    admissionFee: numeric('admission_fee', { precision: 12, scale: 2 })
      .notNull()
      .default('0.00'),
    currency: text('currency').notNull().default('NPR'),
    kycDocumentType: text('kyc_document_type'),
    kycDocumentRef: text('kyc_document_ref'),
    kycFileId: uuid('kyc_file_id').references(() => secureFiles.id, { onDelete: 'set null' }),
    kycStatus: kycStatusEnum('kyc_status').notNull().default('pending'),
    kycVerifiedByUserId: uuid('kyc_verified_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    kycVerifiedAt: timestamp('kyc_verified_at', { withTimezone: true }),
    status: admissionStatusEnum('status').notNull().default('submitted'),
    reviewNotes: text('review_notes'),
    reviewedByUserId: uuid('reviewed_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    checkedInAt: timestamp('checked_in_at', { withTimezone: true }),
    checkedInBedId: uuid('checked_in_bed_id').references(() => beds.id, {
      onDelete: 'set null',
    }),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('adm_app_org_code_uq').on(table.organizationId, table.applicationCode),
    index('adm_app_org_branch_status_idx').on(table.organizationId, table.branchId, table.status),
    index('adm_app_email_idx').on(table.organizationId, table.applicantEmail),
  ]
);

export const residentProfiles = pgTable(
  'resident_profiles',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    residentCode: text('resident_code').notNull(),
    admissionApplicationId: uuid('admission_application_id').references(
      () => admissionApplications.id,
      { onDelete: 'set null' }
    ),
    status: residentStatusEnum('status').notNull().default('onboarding'),
    gender: text('gender').notNull().default('unspecified'),
    institutionOrEmployer: text('institution_or_employer'),
    emergencyContactName: text('emergency_contact_name').notNull(),
    emergencyContactPhone: text('emergency_contact_phone').notNull(),
    idDocumentType: text('id_document_type'),
    idDocumentRef: text('id_document_ref'),
    kycStatus: kycStatusEnum('kyc_status').notNull().default('pending'),
    kycFileId: uuid('kyc_file_id').references(() => secureFiles.id, { onDelete: 'set null' }),
    checkInDate: timestamp('check_in_date', { withTimezone: true }),
    noticeDate: timestamp('notice_date', { withTimezone: true }),
    expectedCheckOutDate: text('expected_check_out_date'),
    checkedOutAt: timestamp('checked_out_at', { withTimezone: true }),
    agreedMonthlyRent: numeric('agreed_monthly_rent', { precision: 12, scale: 2 })
      .notNull()
      .default('0.00'),
    securityDepositHeld: numeric('security_deposit_held', { precision: 12, scale: 2 })
      .notNull()
      .default('0.00'),
    depositRefundedAmount: numeric('deposit_refunded_amount', { precision: 12, scale: 2 }),
    manualDeductionAmount: numeric('manual_deduction_amount', { precision: 12, scale: 2 }),
    currency: text('currency').notNull().default('NPR'),
    checkOutNotes: text('check_out_notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('res_prof_org_user_uq').on(table.organizationId, table.userId),
    uniqueIndex('res_prof_org_code_uq').on(table.organizationId, table.residentCode),
    index('res_prof_org_branch_status_idx').on(table.organizationId, table.branchId, table.status),
  ]
);

export const residentGuardianLinks = pgTable(
  'resident_guardian_links',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    residentUserId: uuid('resident_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    guardianUserId: uuid('guardian_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    relationshipType: text('relationship_type').notNull(),
    isPrimary: boolean('is_primary').notNull().default(true),
    status: guardianLinkStatusEnum('status').notNull().default('active'),
    linkedByUserId: uuid('linked_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    revokedByUserId: uuid('revoked_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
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

export const residentLifecycleEvents = pgTable(
  'resident_lifecycle_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    residentUserId: uuid('resident_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    admissionApplicationId: uuid('admission_application_id').references(
      () => admissionApplications.id,
      { onDelete: 'set null' }
    ),
    eventType: lifecycleEventTypeEnum('event_type').notNull(),
    actorUserId: uuid('actor_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    actorEmail: text('actor_email'),
    summary: text('summary').notNull(),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().default({}).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('res_life_org_created_idx').on(table.organizationId, table.createdAt),
    index('res_life_resident_idx').on(table.organizationId, table.residentUserId),
  ]
);

// ============================================================================
// PHASE 4 — FINANCIAL OPERATIONS (INVOICES, ADJUSTMENTS, PAYMENTS, EXPENSES)
// ============================================================================
export const invoiceTypeEnum = pgEnum('invoice_type', [
  'monthly_rent',
  'admission_fee',
  'security_deposit',
  'utility',
  'other',
]);
export const invoiceStatusEnum = pgEnum('invoice_status', [
  'unpaid',
  'partial',
  'paid',
  'void',
]);
export const adjustmentTypeEnum = pgEnum('adjustment_type', [
  'manual_charge',
  'manual_discount',
  'manual_credit',
]);
export const paymentMethodEnum = pgEnum('payment_method', [
  'cash',
  'bank_transfer',
  'esewa',
  'khalti',
  'fonepay',
  'card',
  'cheque',
]);
export const expenseCategoryEnum = pgEnum('expense_category', [
  'utilities',
  'maintenance',
  'kitchen_supplies',
  'staff_salary',
  'rent_lease',
  'housekeeping',
  'security',
  'internet',
  'other',
]);
export const expenseStatusEnum = pgEnum('expense_status', [
  'recorded',
  'approved',
  'voided',
]);

export const invoices = pgTable(
  'invoices',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    invoiceNumber: text('invoice_number').notNull(),
    residentProfileId: uuid('resident_profile_id')
      .notNull()
      .references(() => residentProfiles.id, { onDelete: 'restrict' }),
    residentUserId: uuid('resident_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    invoiceType: invoiceTypeEnum('invoice_type').notNull().default('monthly_rent'),
    billingMonth: text('billing_month'),
    // Non-null for active monthly_rent invoices; cleared to NULL when voided -> DB-level idempotency
    monthlyRentLock: text('monthly_rent_lock').unique(),
    issueDate: text('issue_date').notNull(),
    dueDate: text('due_date').notNull(),
    currency: text('currency').notNull().default('NPR'),
    baseAmount: numeric('base_amount', { precision: 12, scale: 2 }).notNull(),
    adjustmentAmount: numeric('adjustment_amount', { precision: 12, scale: 2 })
      .notNull()
      .default('0.00'),
    totalAmount: numeric('total_amount', { precision: 12, scale: 2 }).notNull(),
    paidAmount: numeric('paid_amount', { precision: 12, scale: 2 }).notNull().default('0.00'),
    balanceDue: numeric('balance_due', { precision: 12, scale: 2 }).notNull(),
    status: invoiceStatusEnum('status').notNull().default('unpaid'),
    notes: text('notes'),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidReason: text('void_reason'),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('invoices_org_number_uq').on(table.organizationId, table.invoiceNumber),
    index('invoices_org_branch_status_idx').on(table.organizationId, table.branchId, table.status),
    index('invoices_resident_idx').on(table.organizationId, table.residentUserId),
    index('invoices_billing_month_idx').on(table.organizationId, table.billingMonth),
  ]
);

export const invoiceAdjustments = pgTable(
  'invoice_adjustments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    invoiceId: uuid('invoice_id')
      .notNull()
      .references(() => invoices.id, { onDelete: 'restrict' }),
    adjustmentType: adjustmentTypeEnum('adjustment_type').notNull(),
    amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
    signedDelta: numeric('signed_delta', { precision: 12, scale: 2 }).notNull(),
    reason: text('reason').notNull(),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdByEmail: text('created_by_email'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('inv_adj_invoice_idx').on(table.invoiceId),
    index('inv_adj_org_idx').on(table.organizationId, table.createdAt),
  ]
);

export const payments = pgTable(
  'payments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    invoiceId: uuid('invoice_id')
      .notNull()
      .references(() => invoices.id, { onDelete: 'restrict' }),
    residentUserId: uuid('resident_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    receiptNumber: text('receipt_number').notNull(),
    amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
    currency: text('currency').notNull().default('NPR'),
    paymentMethod: paymentMethodEnum('payment_method').notNull().default('cash'),
    referenceNumber: text('reference_number'),
    paidAt: timestamp('paid_at', { withTimezone: true }).defaultNow().notNull(),
    notes: text('notes'),
    recordedByUserId: uuid('recorded_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    recordedByEmail: text('recorded_by_email'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('payments_org_receipt_uq').on(table.organizationId, table.receiptNumber),
    index('payments_org_branch_idx').on(table.organizationId, table.branchId, table.paidAt),
    index('payments_invoice_idx').on(table.invoiceId),
    index('payments_resident_idx').on(table.organizationId, table.residentUserId),
  ]
);

export const expenses = pgTable(
  'expenses',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    expenseCode: text('expense_code').notNull(),
    category: expenseCategoryEnum('category').notNull().default('other'),
    title: text('title').notNull(),
    vendorName: text('vendor_name'),
    amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
    currency: text('currency').notNull().default('NPR'),
    expenseDate: text('expense_date').notNull(),
    paymentMethod: paymentMethodEnum('payment_method').notNull().default('cash'),
    receiptFileId: uuid('receipt_file_id').references(() => secureFiles.id, {
      onDelete: 'set null',
    }),
    status: expenseStatusEnum('status').notNull().default('recorded'),
    notes: text('notes'),
    recordedByUserId: uuid('recorded_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    recordedByEmail: text('recorded_by_email'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('expenses_org_code_uq').on(table.organizationId, table.expenseCode),
    index('expenses_org_branch_date_idx').on(table.organizationId, table.branchId, table.expenseDate),
    index('expenses_category_idx').on(table.organizationId, table.category),
  ]
);

// ============================================================================
// PHASE 5 — KITCHEN & MEAL OPERATIONS (SCHEDULES, MENUS, DIETARY, MANUAL STOCK)
// ============================================================================
export const mealTypeEnum = pgEnum('meal_type', [
  'breakfast',
  'lunch',
  'snacks',
  'dinner',
]);

export const dietaryTypeEnum = pgEnum('dietary_type', [
  'standard',
  'vegetarian',
  'vegan',
  'halal',
  'jain',
  'gluten_free',
  'custom',
]);

export const mealPreferenceDecisionEnum = pgEnum('meal_preference_decision', [
  'opted_in',
  'skipped',
]);

export const kitchenStockCategoryEnum = pgEnum('kitchen_stock_category', [
  'grains_pulses',
  'vegetables_fruits',
  'dairy_eggs',
  'spices_oil',
  'meat_protein',
  'beverages',
  'fuel_packaging',
  'other',
]);

export const kitchenStockMovementTypeEnum = pgEnum('kitchen_stock_movement_type', [
  'restock_in',
  'manual_consumption_out',
  'wastage_out',
  'audit_adjustment',
]);

export const mealSchedules = pgTable(
  'meal_schedules',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    mealType: mealTypeEnum('meal_type').notNull(),
    startTime: text('start_time').notNull(),
    endTime: text('end_time').notNull(),
    cutoffMinutesBefore: integer('cutoff_minutes_before').notNull().default(60),
    isActive: boolean('is_active').notNull().default(true),
    notes: text('notes'),
    updatedByUserId: uuid('updated_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('meal_schedules_branch_type_uq').on(table.branchId, table.mealType),
    index('meal_schedules_org_branch_idx').on(table.organizationId, table.branchId),
  ]
);

export const mealMenuPlans = pgTable(
  'meal_menu_plans',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    menuDate: text('menu_date').notNull(),
    mealType: mealTypeEnum('meal_type').notNull(),
    title: text('title').notNull(),
    description: text('description'),
    dietaryTags: text('dietary_tags').notNull().default('standard'),
    isVegetarian: boolean('is_vegetarian').notNull().default(true),
    isSpecial: boolean('is_special').notNull().default(false),
    notes: text('notes'),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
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

export const residentDietaryPreferences = pgTable(
  'resident_dietary_preferences',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    residentProfileId: uuid('resident_profile_id')
      .notNull()
      .references(() => residentProfiles.id, { onDelete: 'restrict' }),
    residentUserId: uuid('resident_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    dietaryType: dietaryTypeEnum('dietary_type').notNull().default('standard'),
    allergies: text('allergies'),
    specialNotes: text('special_notes'),
    defaultOptIn: boolean('default_opt_in').notNull().default(true),
    updatedByUserId: uuid('updated_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('res_dietary_org_user_uq').on(table.organizationId, table.residentUserId),
    index('res_dietary_org_branch_idx').on(table.organizationId, table.branchId),
  ]
);

export const mealOptOuts = pgTable(
  'meal_opt_outs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    residentUserId: uuid('resident_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    mealDate: text('meal_date').notNull(),
    mealType: mealTypeEnum('meal_type').notNull(),
    decision: mealPreferenceDecisionEnum('decision').notNull().default('opted_in'),
    reason: text('reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('meal_opt_outs_user_date_type_uq').on(
      table.organizationId,
      table.residentUserId,
      table.mealDate,
      table.mealType
    ),
    index('meal_opt_outs_branch_date_idx').on(table.organizationId, table.branchId, table.mealDate),
  ]
);

export const kitchenStockItems = pgTable(
  'kitchen_stock_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    itemCode: text('item_code').notNull(),
    name: text('name').notNull(),
    category: kitchenStockCategoryEnum('category').notNull().default('other'),
    unit: text('unit').notNull().default('kg'),
    quantityOnHand: numeric('quantity_on_hand', { precision: 12, scale: 3 })
      .notNull()
      .default('0.000'),
    reorderLevel: numeric('reorder_level', { precision: 12, scale: 3 })
      .notNull()
      .default('5.000'),
    lastUnitCost: numeric('last_unit_cost', { precision: 12, scale: 2 })
      .notNull()
      .default('0.00'),
    currency: text('currency').notNull().default('NPR'),
    storageLocation: text('storage_location'),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('kitchen_stock_org_code_uq').on(table.organizationId, table.itemCode),
    index('kitchen_stock_org_branch_idx').on(table.organizationId, table.branchId),
  ]
);

export const kitchenStockMovements = pgTable(
  'kitchen_stock_movements',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    stockItemId: uuid('stock_item_id')
      .notNull()
      .references(() => kitchenStockItems.id, { onDelete: 'restrict' }),
    movementType: kitchenStockMovementTypeEnum('movement_type').notNull(),
    quantityDelta: numeric('quantity_delta', { precision: 12, scale: 3 }).notNull(),
    balanceAfter: numeric('balance_after', { precision: 12, scale: 3 }).notNull(),
    unitCost: numeric('unit_cost', { precision: 12, scale: 2 }),
    reason: text('reason').notNull(),
    recordedByUserId: uuid('recorded_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    recordedByEmail: text('recorded_by_email'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('kitchen_mov_item_idx').on(table.stockItemId, table.createdAt),
    index('kitchen_mov_org_branch_idx').on(table.organizationId, table.branchId, table.createdAt),
  ]
);

// ============================================================================
// PHASE 6 — RESIDENT ATTENDANCE, MOVEMENT REGISTER & LEAVE MANAGEMENT
// (STRICTLY RESIDENT-ONLY — NO STAFF ATTENDANCE & HARD-BLOCKED FROM GUARDIANS)
// ============================================================================
export const attendanceSessionEnum = pgEnum('attendance_session', [
  'morning',
  'night_roll_call',
]);

export const attendanceStatusEnum = pgEnum('attendance_status', [
  'present',
  'absent',
  'late',
  'on_approved_leave',
]);

export const movementStatusEnum = pgEnum('movement_status', [
  'out',
  'returned',
]);

export const leaveTypeEnum = pgEnum('leave_type', [
  'home_visit',
  'medical',
  'academic_official',
  'personal',
  'emergency',
]);

export const leaveStatusEnum = pgEnum('leave_status', [
  'pending',
  'approved',
  'rejected',
  'cancelled',
  'completed',
]);

export const residentLeaveRequests = pgTable(
  'resident_leave_requests',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    residentProfileId: uuid('resident_profile_id')
      .notNull()
      .references(() => residentProfiles.id, { onDelete: 'restrict' }),
    residentUserId: uuid('resident_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    leaveCode: text('leave_code').notNull(),
    leaveType: leaveTypeEnum('leave_type').notNull().default('home_visit'),
    startDate: text('start_date').notNull(),
    endDate: text('end_date').notNull(),
    destination: text('destination').notNull(),
    reason: text('reason').notNull(),
    status: leaveStatusEnum('status').notNull().default('pending'),
    reviewedByUserId: uuid('reviewed_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    reviewedByEmail: text('reviewed_by_email'),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    reviewNotes: text('review_notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('res_leave_org_code_uq').on(table.organizationId, table.leaveCode),
    index('res_leave_org_branch_status_idx').on(table.organizationId, table.branchId, table.status),
    index('res_leave_resident_idx').on(table.organizationId, table.residentUserId),
  ]
);

export const attendanceRecords = pgTable(
  'attendance_records',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    residentProfileId: uuid('resident_profile_id')
      .notNull()
      .references(() => residentProfiles.id, { onDelete: 'restrict' }),
    residentUserId: uuid('resident_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    attendanceDate: text('attendance_date').notNull(),
    session: attendanceSessionEnum('session').notNull().default('night_roll_call'),
    status: attendanceStatusEnum('status').notNull().default('present'),
    remarks: text('remarks'),
    recordedByUserId: uuid('recorded_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    recordedByEmail: text('recorded_by_email'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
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

export const residentMovementLogs = pgTable(
  'resident_movement_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    residentProfileId: uuid('resident_profile_id')
      .notNull()
      .references(() => residentProfiles.id, { onDelete: 'restrict' }),
    residentUserId: uuid('resident_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    leaveRequestId: uuid('leave_request_id').references(() => residentLeaveRequests.id, {
      onDelete: 'set null',
    }),
    destination: text('destination').notNull(),
    purpose: text('purpose').notNull(),
    status: movementStatusEnum('status').notNull().default('out'),
    departedAt: timestamp('departed_at', { withTimezone: true }).defaultNow().notNull(),
    expectedReturnAt: timestamp('expected_return_at', { withTimezone: true }).notNull(),
    returnedAt: timestamp('returned_at', { withTimezone: true }),
    loggedOutByUserId: uuid('logged_out_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    loggedOutByEmail: text('logged_out_by_email'),
    loggedInByUserId: uuid('logged_in_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    loggedInByEmail: text('logged_in_by_email'),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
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
// (NO RESIDENT GRIEVANCE TICKETS — STRICTLY STAFF FACILITY MAINTENANCE & NOTICES)
// ============================================================================
export const noticeAudienceEnum = pgEnum('notice_audience', [
  'all_branch_members',
  'residents_only',
  'staff_only',
]);

export const noticePriorityEnum = pgEnum('notice_priority', [
  'normal',
  'important',
  'urgent',
]);

export const maintenanceCategoryEnum = pgEnum('maintenance_category', [
  'electrical',
  'plumbing',
  'furniture',
  'appliance',
  'internet_wifi',
  'sanitation',
  'security_lock',
  'other',
]);

export const maintenanceSeverityEnum = pgEnum('maintenance_severity', [
  'low',
  'medium',
  'high',
  'critical',
]);

export const maintenanceStatusEnum = pgEnum('maintenance_status', [
  'open',
  'in_progress',
  'resolved',
  'cancelled',
]);

export const hostelNotices = pgTable(
  'hostel_notices',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    content: text('content').notNull(),
    audience: noticeAudienceEnum('audience').notNull().default('all_branch_members'),
    priority: noticePriorityEnum('priority').notNull().default('normal'),
    isPinned: boolean('is_pinned').notNull().default(false),
    expiresOn: text('expires_on'),
    isArchived: boolean('is_archived').notNull().default(false),
    publishedByUserId: uuid('published_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    publishedByEmail: text('published_by_email'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('notices_org_branch_idx').on(table.organizationId, table.branchId, table.createdAt),
    index('notices_org_audience_idx').on(table.organizationId, table.audience, table.isArchived),
  ]
);

export const facilityMaintenanceLogs = pgTable(
  'facility_maintenance_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    buildingId: uuid('building_id').references(() => buildings.id, { onDelete: 'set null' }),
    roomId: uuid('room_id').references(() => rooms.id, { onDelete: 'set null' }),
    bedId: uuid('bed_id').references(() => beds.id, { onDelete: 'set null' }),
    assetItemId: uuid('asset_item_id').references(() => propertyInventoryItems.id, {
      onDelete: 'set null',
    }),
    workOrderCode: text('work_order_code').notNull(),
    category: maintenanceCategoryEnum('category').notNull().default('other'),
    severity: maintenanceSeverityEnum('severity').notNull().default('medium'),
    title: text('title').notNull(),
    description: text('description').notNull(),
    status: maintenanceStatusEnum('status').notNull().default('open'),
    estimatedCost: numeric('estimated_cost', { precision: 12, scale: 2 })
      .notNull()
      .default('0.00'),
    actualCost: numeric('actual_cost', { precision: 12, scale: 2 }),
    currency: text('currency').notNull().default('NPR'),
    assignedToName: text('assigned_to_name'),
    reportedByUserId: uuid('reported_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    reportedByEmail: text('reported_by_email'),
    resolvedByUserId: uuid('resolved_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolutionNotes: text('resolution_notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('maint_org_code_uq').on(table.organizationId, table.workOrderCode),
    index('maint_org_branch_status_idx').on(table.organizationId, table.branchId, table.status),
  ]
);


