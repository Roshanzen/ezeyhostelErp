export const OPENAPI_V1_SPEC = {
  openapi: '3.1.0',
  info: {
    title: 'Ezeyhostel ERP — Phase 1–10 API (Complete Hostel Operations, Property Lifecycle & Self-Service)',
    version: '1.10.0',
    description:
      'Multi-tenant, multi-branch Hostel Management ERP REST API covering Phases 1–10 with 100% live route parity: Multi-Tenant Foundation & Membership Governance, Hostel Setup & Property Lifecycle Edits, Admission Lifecycle & Resident 360° Self-Service Portal, Financial Operations & Itemized Statements, Kitchen & Meal Operations, Resident Attendance/Movement/Leave, Hostel Notice Board, Staff Facility Maintenance, and Consolidated Executive Reports with formula-safe CSV Exports. HST-055 Parcel Management and resident grievance ticketing remain excluded.',
  },
  servers: [{ url: '/api/v1', description: 'Ezeyhostel API v1' }],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'Firebase ID JWT',
      },
    },
  },
  security: [{ bearerAuth: [] }],
  paths: {
    '/health': {
      get: {
        tags: ['Platform'],
        summary: 'API health check',
        security: [],
        responses: { '200': { description: 'Service operational' } },
      },
    },
    '/docs/openapi.json': {
      get: {
        tags: ['Platform'],
        summary: 'Retrieve live OpenAPI v1 specification covering all authorized ERP endpoints',
        responses: { '200': { description: 'OpenAPI 3.1 contract specification' } },
      },
    },
    '/auth/me': {
      get: {
        tags: ['Identity & Auth'],
        summary: 'Get authenticated profile, active memberships, and branch scopes',
        responses: {
          '200': { description: 'Authenticated user context' },
          '401': { description: 'Missing, invalid, or revoked token' },
          '403': { description: 'Account deactivated' },
        },
      },
    },
    '/auth/profile': {
      patch: {
        tags: ['Identity & Auth'],
        summary: 'Update personal display name or phone number',
        responses: { '200': { description: 'Profile updated' } },
      },
    },
    '/auth/revoke-sessions': {
      post: {
        tags: ['Identity & Auth'],
        summary: 'Revoke all active tokens issued before current timestamp',
        responses: { '200': { description: 'Session revocation timestamp updated' } },
      },
    },
    '/permissions/matrix': {
      get: {
        tags: ['RBAC'],
        summary: 'Retrieve authoritative 7-role permission matrix and Guardian hard restrictions',
        responses: { '200': { description: 'Role capability matrix' } },
      },
    },
    '/organizations': {
      get: {
        tags: ['Organizations'],
        summary: 'List organizations authorized for the authenticated actor',
        parameters: [
          { name: 'search', in: 'query', schema: { type: 'string' } },
          { name: 'status', in: 'query', schema: { type: 'string', enum: ['active', 'suspended', 'archived'] } },
        ],
        responses: { '200': { description: 'Paginated organization list' } },
      },
      post: {
        tags: ['Organizations'],
        summary: 'Onboard a new hostel organization (Platform Super Admin only)',
        responses: { '201': { description: 'Organization created' }, '403': { description: 'Forbidden' } },
      },
    },
    '/organizations/{orgId}': {
      get: {
        tags: ['Organizations'],
        summary: 'Fetch organization detail with tenant isolation enforcement',
        responses: { '200': { description: 'Organization record' }, '403': { description: 'Cross-tenant denied' } },
      },
      patch: {
        tags: ['Organizations'],
        summary: 'Update organization metadata or status (Super Admin or Org Owner)',
        responses: { '200': { description: 'Organization updated' } },
      },
    },
    '/organizations/{orgId}/branches': {
      get: {
        tags: ['Branches'],
        summary: 'List branches within an organization filtered by caller branch scope',
        responses: { '200': { description: 'Authorized branches list' } },
      },
      post: {
        tags: ['Branches'],
        summary: 'Create a branch within an organization (Super Admin or Org Owner)',
        responses: { '201': { description: 'Branch created' } },
      },
    },
    '/branches/{branchId}': {
      patch: {
        tags: ['Branches'],
        summary: 'Update branch profile or status (tenant and branch verified)',
        responses: { '200': { description: 'Branch updated' } },
      },
    },
    '/organizations/{orgId}/memberships': {
      get: {
        tags: ['Users & RBAC'],
        summary: 'List organization members, roles, and branch scopes',
        responses: { '200': { description: 'Membership roster' } },
      },
      post: {
        tags: ['Users & RBAC'],
        summary: 'Grant organization role and branch-level scopes to an existing or invited email',
        responses: { '201': { description: 'Membership granted' } },
      },
    },
    '/memberships/{membershipId}': {
      patch: {
        tags: ['Users & RBAC'],
        summary: 'Update membership role, status, or assigned branch scopes',
        responses: { '200': { description: 'Membership updated' } },
      },
    },
    '/memberships/{membershipId}/revoke': {
      post: {
        tags: ['Users & RBAC'],
        summary: 'Immediately revoke membership and invalidate target user sessions',
        responses: { '200': { description: 'Membership revoked' } },
      },
    },
    '/users/{userId}/status': {
      post: {
        tags: ['Users & RBAC'],
        summary: 'Activate or deactivate a user account globally (Super Admin or Org Owner)',
        responses: { '200': { description: 'Account status updated' } },
      },
    },
    '/files': {
      get: {
        tags: ['Private Document Vault'],
        summary: 'List private documents scoped by tenant, branch, and role visibility',
        responses: { '200': { description: 'Authorized file metadata list' } },
      },
      post: {
        tags: ['Private Document Vault'],
        summary: 'Upload private file (PDF/PNG/JPEG/TXT, <= 5 MB) with server UUID key confinement',
        responses: { '201': { description: 'File stored privately' } },
      },
    },
    '/files/{fileId}/download': {
      get: {
        tags: ['Private Document Vault'],
        summary: 'Authorized streaming download from confined private storage with audit logging',
        responses: { '200': { description: 'Binary file stream' }, '403': { description: 'Access denied' } },
      },
    },
    '/files/{fileId}': {
      delete: {
        tags: ['Private Document Vault'],
        summary: 'Archive and remove private document (Org Owner or Super Admin)',
        responses: { '200': { description: 'File archived' } },
      },
    },
    '/notifications': {
      get: {
        tags: ['Notifications'],
        summary: 'Fetch personal notification inbox scoped to authorized organization',
        responses: { '200': { description: 'Notification list and unread count' } },
      },
      post: {
        tags: ['Notifications'],
        summary: 'Dispatch targeted notification to organization or branch members',
        responses: { '201': { description: 'Notifications dispatched' } },
      },
    },
    '/notifications/{notificationId}/read': {
      patch: {
        tags: ['Notifications'],
        summary: 'Mark personal notification as read',
        responses: { '200': { description: 'Marked read' } },
      },
    },
    '/notifications/read-all': {
      post: {
        tags: ['Notifications'],
        summary: 'Mark all unread personal notifications as read (optionally filtered by organizationId)',
        responses: { '200': { description: 'Unread notifications marked read' } },
      },
    },
    '/audit-logs': {
      get: {
        tags: ['Audit Trail'],
        summary: 'Query immutable append-only audit logs scoped by tenant and branch',
        responses: { '200': { description: 'Paginated audit events' } },
      },
    },
    '/restricted-ops/probe': {
      get: {
        tags: ['Security'],
        summary: 'Guardian restriction enforcement probe for attendance/movement/leave/meal boundaries',
        responses: {
          '200': { description: 'Permitted staff role' },
          '403': { description: 'Hard-blocked for Guardian role' },
        },
      },
    },
    '/security/verify-phase1': {
      post: {
        tags: ['Security'],
        summary: 'Execute automated Phase 1 & 2 isolation, RBAC, and bed-allocation concurrency suite',
        responses: { '200': { description: 'Structured verification test results' } },
      },
    },
    '/organizations/{orgId}/categories': {
      get: {
        tags: ['Hostel Setup — Pricing'],
        summary: 'List accommodation categories and Decimal rent/deposit configurations',
        responses: { '200': { description: 'Accommodation categories' } },
      },
      post: {
        tags: ['Hostel Setup — Pricing'],
        summary: 'Create accommodation category with Decimal rent, deposit, and admission fee',
        responses: { '201': { description: 'Category created' } },
      },
    },
    '/categories/{categoryId}': {
      patch: {
        tags: ['Hostel Setup — Pricing'],
        summary: 'Update accommodation category pricing, capacity, amenities, or active status',
        responses: { '200': { description: 'Category updated' } },
      },
    },
    '/organizations/{orgId}/buildings': {
      get: {
        tags: ['Hostel Setup — Properties'],
        summary: 'List branch-scoped buildings with floors and bed availability summaries',
        responses: { '200': { description: 'Hydrated buildings' } },
      },
      post: {
        tags: ['Hostel Setup — Properties'],
        summary: 'Create building and optionally seed initial floor records atomically',
        responses: { '201': { description: 'Building created' } },
      },
    },
    '/buildings/{buildingId}': {
      patch: {
        tags: ['Hostel Setup — Properties'],
        summary: 'Update building name, gender policy, operational status, or address notes',
        responses: { '200': { description: 'Building updated' } },
      },
    },
    '/buildings/{buildingId}/floors': {
      post: {
        tags: ['Hostel Setup — Properties'],
        summary: 'Add a floor to an authorized building',
        responses: { '201': { description: 'Floor added' } },
      },
    },
    '/organizations/{orgId}/rooms': {
      get: {
        tags: ['Hostel Setup — Rooms & Beds'],
        summary: 'List rooms with capacity, effective Decimal rent, and nested bed states',
        responses: { '200': { description: 'Hydrated rooms & beds' } },
      },
      post: {
        tags: ['Hostel Setup — Rooms & Beds'],
        summary: 'Create room with capacity and optional atomic bed generation',
        responses: { '201': { description: 'Room created' } },
      },
    },
    '/rooms/{roomId}': {
      patch: {
        tags: ['Hostel Setup — Rooms & Beds'],
        summary: 'Update room capacity (bounded by existing beds), rent override, status, or notes',
        responses: { '200': { description: 'Room updated' }, '409': { description: 'Capacity below existing beds' } },
      },
    },
    '/rooms/{roomId}/beds': {
      post: {
        tags: ['Hostel Setup — Rooms & Beds'],
        summary: 'Add bed with row-level lock preventing capacity overflow',
        responses: { '201': { description: 'Bed created' }, '409': { description: 'Capacity exceeded' } },
      },
    },
    '/beds/{bedId}': {
      patch: {
        tags: ['Hostel Setup — Rooms & Beds'],
        summary: 'Update unoccupied bed status (available, maintenance, out_of_service), rent override, or notes',
        responses: { '200': { description: 'Bed updated' }, '409': { description: 'Occupied bed status locked' } },
      },
    },
    '/beds/{bedId}/allocate': {
      post: {
        tags: ['Hostel Setup — Bed Allocation'],
        summary: 'Transaction-safe FOR UPDATE bed allocation preventing concurrent double booking',
        responses: { '201': { description: 'Bed allocated' }, '409': { description: 'Bed unavailable or conflict' } },
      },
    },
    '/beds/{bedId}/release': {
      post: {
        tags: ['Hostel Setup — Bed Allocation'],
        summary: 'Release occupied bed and free unique allocation locks transactionally',
        responses: { '200': { description: 'Bed released' } },
      },
    },
    '/organizations/{orgId}/availability': {
      get: {
        tags: ['Hostel Setup — Bed Allocation'],
        summary: 'Compute real-time branch-scoped bed availability and occupancy rate',
        responses: { '200': { description: 'Availability report' } },
      },
    },
    '/organizations/{orgId}/inventory': {
      get: {
        tags: ['Hostel Setup — Asset Inventory'],
        summary: 'List branch and room furniture/appliance inventory items',
        responses: { '200': { description: 'Inventory roster' } },
      },
      post: {
        tags: ['Hostel Setup — Asset Inventory'],
        summary: 'Register new property asset with Decimal unit cost and condition',
        responses: { '201': { description: 'Asset registered' } },
      },
    },
    '/inventory/{itemId}': {
      patch: {
        tags: ['Hostel Setup — Asset Inventory'],
        summary: 'Update asset quantity, condition, room assignment, or notes',
        responses: { '200': { description: 'Asset updated' } },
      },
    },
    '/organizations/{orgId}/admissions': {
      get: {
        tags: ['Admission Lifecycle'],
        summary: 'List tenant and branch-scoped admission applications (self-scoped for Residents)',
        responses: { '200': { description: 'Admission applications' } },
      },
      post: {
        tags: ['Admission Lifecycle'],
        summary: 'Submit new admission application with Decimal rent/deposit and private vault KYC link',
        responses: { '201': { description: 'Application submitted' } },
      },
    },
    '/admissions/{admissionId}': {
      patch: {
        tags: ['Admission Lifecycle'],
        summary: 'Verify KYC status, attach private vault file, or transition admission review state',
        responses: { '200': { description: 'Application updated' }, '409': { description: 'Invalid transition' } },
      },
    },
    '/admissions/{admissionId}/check-in': {
      post: {
        tags: ['Admission Lifecycle'],
        summary: 'Atomic FOR UPDATE resident check-in activating profile, membership, and locked bed allocation',
        responses: { '201': { description: 'Resident checked in' }, '409': { description: 'Bed or KYC conflict' } },
      },
    },
    '/organizations/{orgId}/residents': {
      get: {
        tags: ['Resident Lifecycle'],
        summary: 'List active, notice-period, and checked-out resident profiles with active bed and guardians',
        responses: { '200': { description: 'Resident roster' } },
      },
    },
    '/residents/{residentProfileId}/notice': {
      post: {
        tags: ['Resident Lifecycle'],
        summary: 'Record resident move-out notice date and expected check-out date',
        responses: { '200': { description: 'Notice recorded' } },
      },
    },
    '/residents/{residentProfileId}/transfer': {
      post: {
        tags: ['Resident Lifecycle'],
        summary: 'Deadlock-safe atomic room/bed transfer locking source and target beds in deterministic order',
        responses: { '200': { description: 'Resident transferred' }, '409': { description: 'Target bed unavailable' } },
      },
    },
    '/residents/{residentProfileId}/check-out': {
      post: {
        tags: ['Resident Lifecycle'],
        summary: 'Atomic check-out releasing bed allocation locks and recording manual deposit refund settlement',
        responses: { '200': { description: 'Check-out completed' } },
      },
    },
    '/organizations/{orgId}/guardian-links': {
      get: {
        tags: ['Guardian Governance'],
        summary: 'List resident-guardian relationships within authorized scope',
        responses: { '200': { description: 'Guardian links' } },
      },
      post: {
        tags: ['Guardian Governance'],
        summary: 'Link a guardian account to a resident (Manager, Org Owner, or Super Admin)',
        responses: { '201': { description: 'Guardian linked' } },
      },
    },
    '/guardian-links/{linkId}/revoke': {
      post: {
        tags: ['Guardian Governance'],
        summary: 'Revoke a guardian link immediately terminating portal visibility',
        responses: { '200': { description: 'Guardian link revoked' } },
      },
    },
    '/organizations/{orgId}/guardian-portal': {
      get: {
        tags: ['Guardian Governance'],
        summary: 'Strictly bounded Guardian Portal returning only explicitly linked active resident billing/stay summary',
        responses: { '200': { description: 'Linked resident summary' }, '403': { description: 'Role not permitted' } },
      },
    },
    '/organizations/{orgId}/resident-portal': {
      get: {
        tags: ['Resident Self-Service'],
        summary: 'Consolidated 360° Resident My Stay portal (room, billing, receipts, today meals, attendance/leave, notices)',
        parameters: [
          { name: 'residentUserId', in: 'query', schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          '200': { description: 'Resident stay packet' },
          '403': { description: 'Horizontal access denied (RESIDENT_SELF_ONLY) or Guardian hard-blocked' },
        },
      },
    },
    '/organizations/{orgId}/lifecycle-events': {
      get: {
        tags: ['Resident Lifecycle'],
        summary: 'Immutable chronological timeline of admission, KYC, check-in, transfer, and check-out events',
        responses: { '200': { description: 'Lifecycle timeline' } },
      },
    },
    '/organizations/{orgId}/invoices': {
      get: {
        tags: ['Financial Operations'],
        summary: 'List invoices scoped by tenant, branch, resident self, or Guardian linked residents',
        responses: { '200': { description: 'Hydrated invoice list' } },
      },
      post: {
        tags: ['Financial Operations'],
        summary: 'Issue custom resident invoice (admission fee, security deposit, utility, or rent)',
        responses: { '201': { description: 'Invoice created' } },
      },
    },
    '/organizations/{orgId}/invoices/generate-monthly': {
      post: {
        tags: ['Financial Operations'],
        summary: 'Idempotent bulk monthly rent invoice generator protected by PostgreSQL unique billing lock',
        responses: { '201': { description: 'Monthly billing batch result' } },
      },
    },
    '/invoices/{invoiceId}/adjustments': {
      post: {
        tags: ['Financial Operations'],
        summary: 'Record manual charge, discount, or credit with mandatory reason (zero automatic late fees)',
        responses: { '201': { description: 'Adjustment recorded' }, '409': { description: 'Invalid adjustment' } },
      },
    },
    '/invoices/{invoiceId}/void': {
      post: {
        tags: ['Financial Operations'],
        summary: 'Void an unpaid invoice and release monthly rent billing lock if applicable',
        responses: { '200': { description: 'Invoice voided' }, '409': { description: 'Cannot void paid invoice' } },
      },
    },
    '/organizations/{orgId}/payments': {
      get: {
        tags: ['Financial Operations'],
        summary: 'List payment receipts scoped by tenant, branch, resident self, or Guardian linked residents',
        responses: { '200': { description: 'Payment receipts' } },
      },
    },
    '/invoices/{invoiceId}/payments': {
      post: {
        tags: ['Financial Operations'],
        summary: 'Transaction-safe FOR UPDATE partial or full payment recording preventing overpayment',
        responses: { '201': { description: 'Payment recorded with receipt' }, '409': { description: 'Overpayment rejected' } },
      },
    },
    '/organizations/{orgId}/expenses': {
      get: {
        tags: ['Financial Operations'],
        summary: 'List branch-scoped hostel operating expenses (Manager, Org Owner, Super Admin)',
        responses: { '200': { description: 'Expense ledger' } },
      },
      post: {
        tags: ['Financial Operations'],
        summary: 'Record operating expense with optional Private Vault receipt link',
        responses: { '201': { description: 'Expense recorded' } },
      },
    },
    '/expenses/{expenseId}': {
      patch: {
        tags: ['Financial Operations'],
        summary: 'Approve or void an operating expense record',
        responses: { '200': { description: 'Expense updated' } },
      },
    },
    '/organizations/{orgId}/finance/summary': {
      get: {
        tags: ['Financial Operations'],
        summary: 'Exact BigInt cent-precision financial summary and branch-level collection & surplus report',
        responses: { '200': { description: 'Financial summary report' } },
      },
    },
    '/organizations/{orgId}/kitchen/schedules': {
      get: {
        tags: ['Kitchen & Meal Operations'],
        summary: 'List branch-level meal serving timings and opt-out cutoffs (blocked for Guardians)',
        responses: { '200': { description: 'Meal schedules' } },
      },
      put: {
        tags: ['Kitchen & Meal Operations'],
        summary: 'Upsert branch meal schedule serving window and cutoff lead time',
        responses: { '200': { description: 'Schedule saved' } },
      },
    },
    '/organizations/{orgId}/kitchen/menus': {
      get: {
        tags: ['Kitchen & Meal Operations'],
        summary: 'List daily/weekly meal menu plans scoped by branch and date range',
        responses: { '200': { description: 'Meal menus' } },
      },
      put: {
        tags: ['Kitchen & Meal Operations'],
        summary: 'Publish or update a branch meal slot menu (with optional resident alert for special meals)',
        responses: { '200': { description: 'Menu saved' } },
      },
    },
    '/kitchen/menus/{menuId}': {
      delete: {
        tags: ['Kitchen & Meal Operations'],
        summary: 'Remove a planned menu slot (Kitchen Staff, Manager, Owner, Super Admin)',
        responses: { '200': { description: 'Menu deleted' } },
      },
    },
    '/organizations/{orgId}/kitchen/dietary-preferences': {
      get: {
        tags: ['Kitchen & Meal Operations'],
        summary: 'Fetch dietary types and allergy notes (self-scoped for Residents, branch-scoped for Staff, hard-blocked for Guardians)',
        responses: { '200': { description: 'Dietary profiles' }, '403': { description: 'Guardian hard-blocked' } },
      },
      put: {
        tags: ['Kitchen & Meal Operations'],
        summary: 'Update resident dietary profile, allergies, and default opt-in setting',
        responses: { '200': { description: 'Dietary preference updated' } },
      },
    },
    '/organizations/{orgId}/kitchen/headcount': {
      get: {
        tags: ['Kitchen & Meal Operations'],
        summary: 'Compute live meal headcount, dietary breakdown, and allergy callouts (Kitchen Staff, Warden, Manager, Owner only)',
        responses: { '200': { description: 'Daily meal headcount summary' } },
      },
    },
    '/organizations/{orgId}/kitchen/meal-preferences': {
      get: {
        tags: ['Kitchen & Meal Operations'],
        summary: 'List daily resident meal opt-in and skip selections',
        responses: { '200': { description: 'Meal preference selections' } },
      },
      put: {
        tags: ['Kitchen & Meal Operations'],
        summary: 'Record resident opt-in or skip decision for a specific date and meal slot',
        responses: { '200': { description: 'Meal preference saved' } },
      },
    },
    '/organizations/{orgId}/kitchen/stock': {
      get: {
        tags: ['Kitchen & Meal Operations — Manual Stock'],
        summary: 'List pantry stock items with milli-unit precision and low-stock indicators (denied to Residents & Guardians)',
        responses: { '200': { description: 'Kitchen stock roster' } },
      },
      post: {
        tags: ['Kitchen & Meal Operations — Manual Stock'],
        summary: 'Register new manual kitchen pantry item with opening balance and reorder threshold',
        responses: { '201': { description: 'Stock item created' } },
      },
    },
    '/kitchen/stock/{itemId}/adjust': {
      post: {
        tags: ['Kitchen & Meal Operations — Manual Stock'],
        summary: 'Row-locked FOR UPDATE manual stock movement (restock_in, manual_consumption_out, wastage_out, audit_adjustment) — zero auto recipe deductions',
        responses: { '201': { description: 'Manual movement logged' }, '409': { description: 'Insufficient stock or invalid movement' } },
      },
    },
    '/organizations/{orgId}/kitchen/stock-movements': {
      get: {
        tags: ['Kitchen & Meal Operations — Manual Stock'],
        summary: 'Audit history of manual kitchen stock restocks, consumptions, wastage, and adjustments',
        responses: { '200': { description: 'Stock movement ledger' } },
      },
    },
    '/organizations/{orgId}/attendance': {
      get: {
        tags: ['Attendance & Roll Call'],
        summary: 'Load resident-only daily attendance register and summary counts (self-scoped for Residents, hard-blocked for Guardians & Kitchen Staff)',
        responses: { '200': { description: 'Daily attendance register' }, '403': { description: 'Guardian hard-blocked or role denied' } },
      },
      put: {
        tags: ['Attendance & Roll Call'],
        summary: 'Batch save morning or night roll-call attendance strictly for active/notice residents in an authorized branch',
        responses: { '200': { description: 'Attendance records saved' }, '400': { description: 'Staff attendance or invalid branch rejected' } },
      },
    },
    '/organizations/{orgId}/movements': {
      get: {
        tags: ['Gate Movement Register'],
        summary: 'List resident gate departures, returns, and overdue flags (resident-only, no overnight guests, Guardian hard-blocked)',
        responses: { '200': { description: 'Movement register' } },
      },
    },
    '/organizations/{orgId}/movements/depart': {
      post: {
        tags: ['Gate Movement Register'],
        summary: 'Log resident gate exit with destination, purpose, expected return timestamp, and concurrent double-exit lock',
        responses: { '201': { description: 'Departure logged' }, '409': { description: 'Resident already out at gate' } },
      },
    },
    '/movements/{movementId}/return': {
      post: {
        tags: ['Gate Movement Register'],
        summary: 'Row-locked FOR UPDATE resident return confirmation closing open gate movement record',
        responses: { '200': { description: 'Return logged' }, '409': { description: 'Already returned' } },
      },
    },
    '/organizations/{orgId}/leaves': {
      get: {
        tags: ['Temporary Leave Management'],
        summary: 'List resident leave requests (self-scoped for Residents, branch-scoped for Wardens/Managers, Guardian hard-blocked)',
        responses: { '200': { description: 'Leave requests' } },
      },
      post: {
        tags: ['Temporary Leave Management'],
        summary: 'Submit temporary resident leave request with date-window validation',
        responses: { '201': { description: 'Leave request created' } },
      },
    },
    '/leaves/{leaveId}/decision': {
      post: {
        tags: ['Temporary Leave Management'],
        summary: 'Approve, reject, complete, or self-cancel a temporary leave request (notifying only the resident, never Guardians)',
        responses: { '200': { description: 'Leave status updated' }, '403': { description: 'Self-approval blocked' } },
      },
    },
    '/organizations/{orgId}/notices': {
      get: {
        tags: ['Hostel Notice Board'],
        summary: 'List tenant and branch-scoped operational notices with audience and expiry filtering (Guardian hard-blocked)',
        responses: { '200': { description: 'Filtered hostel notices' }, '403': { description: 'Guardian hard-blocked' } },
      },
      post: {
        tags: ['Hostel Notice Board'],
        summary: 'Publish hostel circular/notice with optional pin, expiry date, and scoped inbox notification dispatch (excluding Guardians)',
        responses: { '201': { description: 'Notice published' } },
      },
    },
    '/notices/{noticeId}': {
      patch: {
        tags: ['Hostel Notice Board'],
        summary: 'Pin, unpin, or archive an existing hostel notice within authorized tenant/branch scope',
        responses: { '200': { description: 'Notice updated' } },
      },
    },
    '/organizations/{orgId}/maintenance': {
      get: {
        tags: ['Staff Facility Maintenance'],
        summary: 'List staff-only facility and room maintenance work orders (denied to Residents & Guardians; no resident ticketing)',
        responses: { '200': { description: 'Maintenance work orders' }, '403': { description: 'Forbidden for Residents & Guardians' } },
      },
      post: {
        tags: ['Staff Facility Maintenance'],
        summary: 'Log staff facility maintenance work order linking building/room/bed/asset and optionally marking unoccupied bed as maintenance',
        responses: { '201': { description: 'Work order created' } },
      },
    },
    '/maintenance/{workOrderId}': {
      patch: {
        tags: ['Staff Facility Maintenance'],
        summary: 'Transition maintenance work order state (open -> in_progress -> resolved/cancelled) and optionally restore bed availability',
        responses: { '200': { description: 'Work order updated' }, '409': { description: 'Invalid transition' } },
      },
    },
    '/organizations/{orgId}/reports/executive': {
      get: {
        tags: ['Consolidated Executive Reports'],
        summary: 'Compute live multi-branch executive KPIs across occupancy, cent-exact finance, today roll call/gate, pantry valuation, and maintenance',
        responses: { '200': { description: 'Executive operations report' } },
      },
    },
    '/organizations/{orgId}/reports/export': {
      get: {
        tags: ['Consolidated Executive Reports'],
        summary: 'Export formula-injection-safe CSV reports (occupancy, invoices, expenses, attendance, pantry, maintenance) for authorized roles',
        responses: { '200': { description: 'RFC-4180 formula-safe CSV stream' }, '403': { description: 'Export permission denied' } },
      },
    },
    '/organizations/{orgId}/payment-proofs': {
      get: {
        tags: ['Financial Operations'],
        summary: 'List bank payment proof submissions (self-scoped for Residents, linked for Guardians, branch-scoped for Staff)',
        responses: { '200': { description: 'Payment proof submissions' } },
      },
    },
    '/organizations/{orgId}/invoices/{invoiceId}/bank-proofs': {
      post: {
        tags: ['Financial Operations'],
        summary: 'Submit bank transfer proof image stored in Private Vault with pending_verification status',
        responses: { '201': { description: 'Payment proof submitted' }, '403': { description: 'Self or linked resident check failed' } },
      },
    },
    '/organizations/{orgId}/payment-proofs/{proofId}/decision': {
      post: {
        tags: ['Financial Operations'],
        summary: 'Approve (recording transaction-safe payment) or reject a pending bank payment proof',
        responses: { '200': { description: 'Payment proof decision applied' }, '409': { description: 'Already reviewed or invalid amount' } },
      },
    },
    '/organizations/{orgId}/invoices/{invoiceId}/receipt.pdf': {
      get: {
        tags: ['Financial Operations'],
        summary: 'Download PDF receipt and itemized fee statement for an authorized invoice',
        responses: { '200': { description: 'application/pdf binary stream' } },
      },
    },
    '/organizations/{orgId}/payments/dynamic-qr': {
      post: {
        tags: ['Financial Operations'],
        summary: 'Generate gateway-signed dynamic QR payload (returns 501 when merchant gateway credentials are not configured)',
        responses: { '501': { description: 'Payment gateway not configured' } },
      },
    },
    '/organizations/{orgId}/facilities/slots': {
      get: {
        tags: ['Shared Facilities'],
        summary: 'List active shared facility slots and user reservation status (Guardian hard-blocked)',
        responses: { '200': { description: 'Facility slots' } },
      },
      post: {
        tags: ['Shared Facilities'],
        summary: 'Create a reservable facility slot for a branch (Owner/Manager only)',
        responses: { '201': { description: 'Facility slot created' } },
      },
    },
    '/organizations/{orgId}/facilities/slots/{slotId}/reserve': {
      post: {
        tags: ['Shared Facilities'],
        summary: 'Reserve a shared facility slot using PostgreSQL FOR UPDATE row locking',
        responses: { '200': { description: 'Slot reserved' }, '409': { description: 'Slot full or already reserved' } },
      },
    },
    '/organizations/{orgId}/facilities/slots/{slotId}/cancel': {
      post: {
        tags: ['Shared Facilities'],
        summary: 'Cancel caller active facility slot reservation',
        responses: { '200': { description: 'Reservation cancelled' } },
      },
    },
    '/organizations/{orgId}/laundry/vendors': {
      get: {
        tags: ['External Laundry'],
        summary: 'List active branch laundry vendors (Guardian hard-blocked)',
        responses: { '200': { description: 'Laundry vendors' } },
      },
      post: {
        tags: ['External Laundry'],
        summary: 'Create a branch laundry vendor with per-kg and heavy-item pricing (Owner/Manager only)',
        responses: { '201': { description: 'Laundry vendor created' } },
      },
    },
    '/organizations/{orgId}/laundry/orders': {
      get: {
        tags: ['External Laundry'],
        summary: 'List laundry orders (self-scoped for Residents, branch-scoped for Staff, Guardian hard-blocked)',
        responses: { '200': { description: 'Laundry orders' } },
      },
      post: {
        tags: ['External Laundry'],
        summary: 'Create a laundry order with BigInt cent pricing and server-derived payer identity',
        responses: { '201': { description: 'Laundry order created' } },
      },
    },
    '/organizations/{orgId}/laundry/orders/{orderId}': {
      patch: {
        tags: ['External Laundry'],
        summary: 'Update laundry order lifecycle status (Owner/Manager only)',
        responses: { '200': { description: 'Laundry order updated' } },
      },
    },
    '/organizations/{orgId}/emergency/contacts': {
      get: {
        tags: ['Emergency SOS'],
        summary: 'List branch reception, warden/manager, and local emergency contacts (Guardian hard-blocked)',
        responses: { '200': { description: 'Emergency contacts' } },
      },
    },
    '/organizations/{orgId}/emergency/sos': {
      get: {
        tags: ['Emergency SOS'],
        summary: 'List SOS alerts (self-scoped for Residents, branch-scoped for Staff, Guardian hard-blocked)',
        responses: { '200': { description: 'SOS alerts' } },
      },
      post: {
        tags: ['Emergency SOS'],
        summary: 'Dispatch SOS alert and notify branch wardens/managers/owners',
        responses: { '201': { description: 'SOS alert dispatched' } },
      },
    },
    '/organizations/{orgId}/emergency/sos/{alertId}': {
      patch: {
        tags: ['Emergency SOS'],
        summary: 'Acknowledge or resolve an SOS alert (Warden/Manager/Owner)',
        responses: { '200': { description: 'SOS alert updated' } },
      },
    },
  },
} as const;
