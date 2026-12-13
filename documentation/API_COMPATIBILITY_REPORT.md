# Ezeyhostel — Complete API Contract Compatibility Report

> Verified directly against `ezeyhostelErp/src/server/*`, `ezeyhostelErp/src/shared/rbac.ts`, `EzeyhostelApp/src/*`, and `EzeyhostelApp/composeApp/src/*`.

## 1. Authentication & Identity Contract

| Client | Previous Auth Mechanism | Authoritative Backend (`ezeyhostelErp`) | Target Unified Contract |
| :--- | :--- | :--- | :--- |
| **`ezeyhostelErp` Web** | Firebase Google Sign-In (`firebase/auth`) -> `Authorization: Bearer <Firebase ID Token>` -> `GET /api/v1/auth/me` | `requireAuth` (`adminAuth.verifyIdToken`) + `syncAuthenticatedUser` + `evaluateSessionValidity` | Authoritative (`GoogleAuthProvider` + Email/Password -> `/api/v1/auth/me`; includes `Bank Proofs` tab in `FinanceSection.tsx`) |
| **`EzeyhostelApp/src` React** | Unauthenticated `HostelContext` role/branch dropdown + static mock state | Same Firebase project (`precise-hue-fc70r`) + `/api/v1/auth/me` | **Implemented:** Firebase Auth (`GoogleAuthProvider` + Email/Password) -> `GET /api/v1/auth/me` + server-authorized Org/Branch picker |
| **`EzeyhostelApp/composeApp` KMP** | Custom `POST auth/login` + `POST auth/refresh` + `POST auth/switch-context` | No `/auth/login` or `/auth/refresh` routes exist on backend | **Implemented:** Firebase Identity Toolkit REST (`accounts:signInWithPassword` + Secure Token refresh) -> `Authorization: Bearer <Firebase ID Token>` -> `GET /api/v1/auth/me` (native Android/iOS Google Sign-In SDK requires adding `google-services.json` / OAuth client config if native social popup is desired on mobile) |

### Role Identifier Alignment
| `ezeyhostelErp` `EffectiveRole` | `EzeyhostelApp/src` (Old) | `EzeyhostelApp/composeApp` (Old) | Target Unified Role Mapping (Implemented) |
| :--- | :--- | :--- | :--- |
| `platform_super_admin` | *(absent)* | *(absent)* | `PLATFORM_SUPER_ADMIN` (`platform_super_admin`) |
| `organization_owner` | `owner` | `OWNER` | `ORGANIZATION_OWNER` (`organization_owner`) |
| `manager` | *(absent)* | *(absent)* | `MANAGER` (`manager`) |
| `warden` | `warden` | `WARDEN` | `WARDEN` (`warden`) |
| `kitchen_staff` | `kitchen` | `KITCHEN` | `KITCHEN_STAFF` (`kitchen_staff`) |
| `resident` | `resident` | `RESIDENT` | `RESIDENT` (`resident`) |
| `guardian` | `guardian` | `GUARDIAN` | `GUARDIAN` (`guardian`) |

---

## 2. Screen-by-Screen Endpoint Compatibility Matrix

All protected endpoints require `Authorization: Bearer <Firebase_ID_Token>` and return structured errors:
`401 UNAUTHORIZED | INVALID_TOKEN | TOKEN_REVOKED`, `403 ACCOUNT_DEACTIVATED | CROSS_TENANT_DENIED | CROSS_BRANCH_DENIED | ROLE_PERMISSION_DENIED | GUARDIAN_RESTRICTED | RESIDENT_SELF_ONLY`, `409 DUPLICATE_* | CONFLICT`, `400 VALIDATION_ERROR`.

### A. Kotlin Multiplatform Screens (`EzeyhostelApp/composeApp/src/commonMain/kotlin/com/ezeyhostel/presentation/`)

| Screen | Old KMP Endpoint | Authoritative `/api/v1` Endpoint(s) | Method | Org ID | Branch Scope | Capabilities | Gap / Resolution |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `AuthScreen` | `POST auth/login`, `POST auth/switch-context`, `POST notifications/device-token` | Firebase Identity Toolkit + `GET /auth/me` | `GET` | Optional (from `/auth/me` memberships) | Returned per membership | Authenticated user | Replace custom `auth/login` with Firebase Auth + `/auth/me`; client selects active org/branch from server memberships. Push registration unavailable until FCM/APNs table added. |
| `ResidentDashboardScreen` | `GET residents/{id}/dashboard?branchId=...` | `GET /organizations/{orgId}/resident-portal` (Resident/Staff), `GET /organizations/{orgId}/guardian-portal` (Guardian), `GET /organizations/{orgId}/reports/executive` (Owner/Manager/Warden) | `GET` | Required | Self / Linked / Assigned / All (Owner) | `resident:read` / `guardian:portal_read` / `report:read` | Map KMP dashboard DTOs to `/resident-portal` (and `/guardian-portal` / `/reports/executive` by role). |
| `PaymentsScreen` | `GET residents/{id}/invoices`, `POST payments/dynamic-qr`, `POST invoices/{id}/bank-proofs`, `GET invoices/{id}/receipt.pdf` | `GET /organizations/{orgId}/invoices`, `GET /organizations/{orgId}/resident-portal`, `GET /organizations/{orgId}/guardian-portal`, `POST /organizations/{orgId}/invoices/{invoiceId}/bank-proofs`, `GET /organizations/{orgId}/payment-proofs`, `POST /organizations/{orgId}/payment-proofs/{proofId}/decision`, `GET /organizations/{orgId}/invoices/{invoiceId}/receipt.pdf`, `POST /organizations/{orgId}/payments/dynamic-qr` | `GET` / `POST` | Required | Self / Linked / Branch | `finance:read` / `finance:guardian_read` / `payment:record` | **Phase 8 Added:** `payment_proof_submissions` table + bank-proof upload/decision + PDF receipt generation; Dynamic QR returns `501 PAYMENT_GATEWAY_NOT_CONFIGURED` until merchant gateway keys are configured. |
| `MealsScreen` | `GET branches/{id}/meals?day=...`, `PUT meals/{id}/skip-notice` | `GET /organizations/{orgId}/resident-portal`, `GET /organizations/{orgId}/kitchen/menus`, `GET /organizations/{orgId}/kitchen/meal-preferences`, `PUT /organizations/{orgId}/kitchen/meal-preferences`, `GET /organizations/{orgId}/kitchen/headcount` | `GET` / `PUT` | Required | Resident branch / Staff assigned | `kitchen:read`, `kitchen:dietary_read`, `kitchen:dietary_manage` (`GUARDIAN_RESTRICTED`) | Map to `/kitchen/menus` + `/kitchen/meal-preferences` (keyed by `branchId`, `mealDate`, `mealType`, `decision: opted_in|skipped`). |
| `LeaveScreen` | `GET residents/{id}/leave-requests`, `POST leave-requests` | `GET /organizations/{orgId}/leaves`, `POST /organizations/{orgId}/leaves`, `POST /leaves/{leaveId}/decision` | `GET` / `POST` | Required | Self / Staff assigned | `leave:read`, `leave:request`, `leave:approve` (`GUARDIAN_RESTRICTED`) | Map `departureIso`/`expectedReturnIso` -> `startDate`/`endDate`, `leaveType`, `destination`, `reason`. |
| `MaintenanceScreen` | `GET residents/{id}/maintenance-tickets`, `POST maintenance-tickets` | `GET /organizations/{orgId}/maintenance`, `POST /organizations/{orgId}/maintenance`, `PATCH /maintenance/{workOrderId}` | `GET` / `POST` / `PATCH` | Required | Staff assigned only | `maintenance:read`, `maintenance:manage` (Denied to `resident` & `guardian`) | **RBAC Preserved:** Backend explicitly limits maintenance work orders to staff (`facilityMaintenanceLogs`). Resident UI displays clear unavailable notice; staff roles can view/manage work orders. |
| `FacilitiesScreen` | `GET branches/{id}/facilities/slots`, `POST facilities/slots/{id}/reserve`, `POST facilities/slots/{id}/cancel` | `GET /organizations/{orgId}/facilities/slots`, `POST /organizations/{orgId}/facilities/slots`, `POST /organizations/{orgId}/facilities/slots/{slotId}/reserve`, `POST /organizations/{orgId}/facilities/slots/{slotId}/cancel` | `GET` / `POST` | Required | Resident branch / Staff assigned | `property:read`, `property:manage` (`GUARDIAN_RESTRICTED`) | **Phase 8 Added:** `facility_slots` + `facility_reservations` tables with `FOR UPDATE` reservation locks. |
| `LaundryScreen` | `GET branches/{id}/laundry/vendors`, `GET residents/{id}/laundry/orders`, `POST laundry/orders` | `GET /organizations/{orgId}/laundry/vendors`, `POST /organizations/{orgId}/laundry/vendors`, `GET /organizations/{orgId}/laundry/orders`, `POST /organizations/{orgId}/laundry/orders`, `PATCH /organizations/{orgId}/laundry/orders/{orderId}` | `GET` / `POST` / `PATCH` | Required | Self / Staff assigned | `property:read`, `property:manage` (`GUARDIAN_RESTRICTED`) | **Phase 8 Added:** `laundry_vendors` + `laundry_orders` tables with server-derived payer identity and `BigInt` cent pricing. |
| `EmergencySosScreen` | `GET branches/{id}/emergency/contacts`, `POST emergency/sos` | `GET /organizations/{orgId}/emergency/contacts`, `GET /organizations/{orgId}/emergency/sos`, `POST /organizations/{orgId}/emergency/sos`, `PATCH /organizations/{orgId}/emergency/sos/{alertId}` | `GET` / `POST` / `PATCH` | Required | Self / Staff assigned | `org:read` / `resident:manage` (`GUARDIAN_RESTRICTED`) | **Phase 8 Added:** `sos_alerts` table + branch emergency contacts from PostgreSQL + warden/owner inbox notifications. |

---

### B. React Mobile-Portal Screens (`EzeyhostelApp/src/screens/`)

| Screen | Authoritative `/api/v1` Endpoint(s) | Required Role / Capabilities | Notes |
| :--- | :--- | :--- | :--- |
| `ResidentHomeScreen` | `GET /organizations/{orgId}/resident-portal` | `resident` (`resident:read`) | Live profile, active bed, billing due/deposit, today meals, notices, gate status |
| `ResidentRentScreen` | `GET /organizations/{orgId}/resident-portal`, `GET .../payment-proofs`, `POST .../invoices/{id}/bank-proofs`, `GET .../invoices/{id}/receipt.pdf`, `POST .../payments/dynamic-qr` | `resident` (`finance:read`) | Bank proof upload -> `pending_verification`; Dynamic QR returns `501` unavailable state unless gateway configured |
| `ResidentMealsScreen` | `GET .../kitchen/menus`, `GET .../kitchen/meal-preferences`, `PUT .../kitchen/meal-preferences` | `resident` (`kitchen:read`, `kitchen:dietary_manage`) | Real PostgreSQL meal menus & opt-in/skip toggle |
| `ResidentRequestsScreen` | `GET/POST .../leaves`, `GET/POST .../facilities/slots/{id}/reserve|cancel` | `resident` (`leave:read/request`, `property:read`) | Maintenance submission displays staff-only unavailable message per RBAC |
| `ResidentLaundrySosScreen` | `GET/POST .../laundry/*`, `GET/POST .../emergency/*`, `PATCH .../emergency/sos/{id}` | `resident` / `warden` / `manager` / `organization_owner` | Real DB-backed laundry orders & SOS alerts |
| `CommunicationPolicyScreen` | `GET .../notices`, `GET /notifications`, `POST /notifications/read-all`, `PATCH /notifications/{id}/read` | Authenticated members (`notice:read` except Guardian; `/notifications` for all) | Direct 1:1 Warden chat & Policy ACK persistence do not exist in backend; displays notices/notifications + unavailable state for chat |
| `GuardianHomeScreen` & `GuardianRentScreen` & `GuardianNoticesScreen` | `GET /organizations/{orgId}/guardian-portal`, `GET/POST .../payment-proofs` / `bank-proofs`, `GET .../receipt.pdf`, `GET /notifications` | `guardian` (`guardian:portal_read`, `finance:guardian_read`) | Strictly excludes operational notices/meals/attendance/leaves (`GUARDIAN_RESTRICTED` enforced) |
| `WardenDashboardScreen` | `GET .../reports/executive`, `GET .../leaves`, `POST /leaves/{id}/decision`, `GET/PATCH .../emergency/sos` | `warden` / `manager` / `organization_owner` | Real branch KPIs, leave approvals, SOS triage |
| `WardenBedsScreen` | `GET .../availability`, `GET .../admissions`, `POST /beds/{id}/allocate`, `POST /beds/{id}/release`, `POST /admissions/{id}/check-in` | `warden` / `manager` / `organization_owner` (`bed:allocate`) | Real PostgreSQL `FOR UPDATE` bed allocation & release |
| `WardenRegisterScreen` | `GET .../movements`, `POST .../movements/depart`, `POST /movements/{id}/return`, `GET/PUT .../attendance` | `warden` / `manager` / `organization_owner` (`movement:*`, `attendance:*`) | Visitor/overnight guest register explicitly excluded by backend (`routes.ts:168`); shows unavailable notice |
| `KitchenOperationsScreen` | `GET .../kitchen/headcount`, `GET/PUT .../kitchen/menus`, `GET .../kitchen/stock`, `POST /kitchen/stock/{id}/adjust` | `kitchen_staff` / `warden` / `manager` / `organization_owner` | Real daily plate headcounts, allergies, and row-locked pantry stock ledger |
| `OwnerDashboardScreen` | `GET .../reports/executive`, `GET .../finance/summary`, `GET .../branches`, `GET .../audit-logs` | `organization_owner` / `platform_super_admin` | Real multi-branch occupancy, cent-exact revenue/expenses, and audit summary |
