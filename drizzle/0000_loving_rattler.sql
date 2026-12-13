CREATE TABLE `accommodation_categories` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36),
	`name` varchar(128) NOT NULL,
	`code` varchar(64) NOT NULL,
	`default_capacity` int NOT NULL DEFAULT 1,
	`monthly_rent` decimal(12,2) NOT NULL,
	`security_deposit` decimal(12,2) NOT NULL DEFAULT '0.00',
	`admission_fee` decimal(12,2) NOT NULL DEFAULT '0.00',
	`currency` varchar(16) NOT NULL DEFAULT 'NPR',
	`amenities` json NOT NULL,
	`is_active` boolean NOT NULL DEFAULT true,
	`created_by_user_id` char(36),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `accommodation_categories_id` PRIMARY KEY(`id`),
	CONSTRAINT `accom_cat_org_code_uq` UNIQUE(`organization_id`,`code`)
);
--> statement-breakpoint
CREATE TABLE `admission_applications` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36) NOT NULL,
	`application_code` varchar(64) NOT NULL,
	`applicant_user_id` char(36),
	`applicant_name` varchar(191) NOT NULL,
	`applicant_email` varchar(191) NOT NULL,
	`applicant_phone` varchar(64),
	`gender` varchar(32) NOT NULL DEFAULT 'unspecified',
	`institution_or_employer` varchar(191),
	`emergency_contact_name` varchar(191) NOT NULL,
	`emergency_contact_phone` varchar(64) NOT NULL,
	`preferred_category_id` char(36),
	`planned_move_in_date` varchar(32) NOT NULL,
	`agreed_monthly_rent` decimal(12,2) NOT NULL,
	`security_deposit` decimal(12,2) NOT NULL DEFAULT '0.00',
	`admission_fee` decimal(12,2) NOT NULL DEFAULT '0.00',
	`currency` varchar(16) NOT NULL DEFAULT 'NPR',
	`kyc_document_type` varchar(64),
	`kyc_document_ref` varchar(128),
	`kyc_file_id` char(36),
	`kyc_status` enum('pending','verified','rejected') NOT NULL DEFAULT 'pending',
	`kyc_verified_by_user_id` char(36),
	`kyc_verified_at` datetime(3),
	`status` enum('submitted','under_review','approved','checked_in','rejected','withdrawn','checked_out') NOT NULL DEFAULT 'submitted',
	`review_notes` text,
	`reviewed_by_user_id` char(36),
	`reviewed_at` datetime(3),
	`checked_in_at` datetime(3),
	`checked_in_bed_id` char(36),
	`created_by_user_id` char(36),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `admission_applications_id` PRIMARY KEY(`id`),
	CONSTRAINT `adm_app_org_code_uq` UNIQUE(`organization_id`,`application_code`)
);
--> statement-breakpoint
CREATE TABLE `attendance_records` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36) NOT NULL,
	`resident_profile_id` char(36) NOT NULL,
	`resident_user_id` char(36) NOT NULL,
	`attendance_date` varchar(32) NOT NULL,
	`session` enum('morning','night_roll_call') NOT NULL DEFAULT 'night_roll_call',
	`status` enum('present','absent','late','on_approved_leave') NOT NULL DEFAULT 'present',
	`remarks` text,
	`recorded_by_user_id` char(36),
	`recorded_by_email` varchar(191),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `attendance_records_id` PRIMARY KEY(`id`),
	CONSTRAINT `attendance_org_res_date_sess_uq` UNIQUE(`organization_id`,`resident_user_id`,`attendance_date`,`session`)
);
--> statement-breakpoint
CREATE TABLE `audit_logs` (
	`id` char(36) NOT NULL,
	`organization_id` char(36),
	`branch_id` char(36),
	`actor_user_id` char(36),
	`actor_email` varchar(191),
	`actor_role` varchar(64) NOT NULL,
	`action` varchar(128) NOT NULL,
	`resource_type` varchar(64) NOT NULL,
	`resource_id` varchar(128),
	`outcome` enum('allowed','denied','error') NOT NULL DEFAULT 'allowed',
	`ip_address` varchar(64),
	`user_agent` text,
	`metadata` json NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `audit_logs_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `bed_allocations` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36) NOT NULL,
	`bed_id` char(36) NOT NULL,
	`room_id` char(36) NOT NULL,
	`resident_user_id` char(36) NOT NULL,
	`allocated_by_user_id` char(36),
	`status` enum('active','released') NOT NULL DEFAULT 'active',
	`active_bed_lock` char(36),
	`active_resident_lock` varchar(128),
	`effective_monthly_rent` decimal(12,2) NOT NULL,
	`started_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`released_at` datetime(3),
	`release_reason` text,
	CONSTRAINT `bed_allocations_id` PRIMARY KEY(`id`),
	CONSTRAINT `bed_allocations_active_bed_lock_unique` UNIQUE(`active_bed_lock`),
	CONSTRAINT `bed_allocations_active_resident_lock_unique` UNIQUE(`active_resident_lock`)
);
--> statement-breakpoint
CREATE TABLE `beds` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36) NOT NULL,
	`room_id` char(36) NOT NULL,
	`bed_code` varchar(64) NOT NULL,
	`monthly_rent_override` decimal(12,2),
	`status` enum('available','reserved','occupied','maintenance','out_of_service') NOT NULL DEFAULT 'available',
	`current_occupant_user_id` char(36),
	`occupied_at` datetime(3),
	`notes` text,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `beds_id` PRIMARY KEY(`id`),
	CONSTRAINT `beds_room_code_uq` UNIQUE(`room_id`,`bed_code`)
);
--> statement-breakpoint
CREATE TABLE `branches` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`name` varchar(191) NOT NULL,
	`code` varchar(64) NOT NULL,
	`address` text,
	`city` varchar(128),
	`country` varchar(64) NOT NULL DEFAULT 'Nepal',
	`phone` varchar(64),
	`status` enum('active','inactive','archived') NOT NULL DEFAULT 'active',
	`created_by_user_id` char(36),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `branches_id` PRIMARY KEY(`id`),
	CONSTRAINT `branches_org_code_uq` UNIQUE(`organization_id`,`code`)
);
--> statement-breakpoint
CREATE TABLE `buildings` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36) NOT NULL,
	`name` varchar(128) NOT NULL,
	`code` varchar(64) NOT NULL,
	`gender_policy` enum('mixed','male_only','female_only') NOT NULL DEFAULT 'mixed',
	`total_floors` int NOT NULL DEFAULT 1,
	`address_notes` text,
	`status` enum('active','maintenance','archived') NOT NULL DEFAULT 'active',
	`created_by_user_id` char(36),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `buildings_id` PRIMARY KEY(`id`),
	CONSTRAINT `buildings_branch_code_uq` UNIQUE(`branch_id`,`code`)
);
--> statement-breakpoint
CREATE TABLE `expenses` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36) NOT NULL,
	`expense_code` varchar(64) NOT NULL,
	`category` enum('utilities','maintenance','kitchen_supplies','staff_salary','rent_lease','housekeeping','security','internet','other') NOT NULL DEFAULT 'other',
	`title` varchar(191) NOT NULL,
	`vendor_name` varchar(191),
	`amount` decimal(12,2) NOT NULL,
	`currency` varchar(16) NOT NULL DEFAULT 'NPR',
	`expense_date` varchar(32) NOT NULL,
	`payment_method` enum('cash','bank_transfer','esewa','khalti','fonepay','card','cheque') NOT NULL DEFAULT 'cash',
	`receipt_file_id` char(36),
	`status` enum('recorded','approved','voided') NOT NULL DEFAULT 'recorded',
	`notes` text,
	`recorded_by_user_id` char(36),
	`recorded_by_email` varchar(191),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `expenses_id` PRIMARY KEY(`id`),
	CONSTRAINT `expenses_org_code_uq` UNIQUE(`organization_id`,`expense_code`)
);
--> statement-breakpoint
CREATE TABLE `facility_maintenance_logs` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36) NOT NULL,
	`building_id` char(36),
	`room_id` char(36),
	`bed_id` char(36),
	`asset_item_id` char(36),
	`work_order_code` varchar(64) NOT NULL,
	`category` enum('electrical','plumbing','furniture','appliance','internet_wifi','sanitation','security_lock','other') NOT NULL DEFAULT 'other',
	`severity` enum('low','medium','high','critical') NOT NULL DEFAULT 'medium',
	`title` varchar(255) NOT NULL,
	`description` text NOT NULL,
	`status` enum('open','in_progress','resolved','cancelled') NOT NULL DEFAULT 'open',
	`estimated_cost` decimal(12,2) NOT NULL DEFAULT '0.00',
	`actual_cost` decimal(12,2),
	`currency` varchar(16) NOT NULL DEFAULT 'NPR',
	`assigned_to_name` varchar(128),
	`reported_by_user_id` char(36),
	`reported_by_email` varchar(191),
	`resolved_by_user_id` char(36),
	`resolved_at` datetime(3),
	`resolution_notes` text,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `facility_maintenance_logs_id` PRIMARY KEY(`id`),
	CONSTRAINT `maint_org_code_uq` UNIQUE(`organization_id`,`work_order_code`)
);
--> statement-breakpoint
CREATE TABLE `facility_reservations` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36) NOT NULL,
	`slot_id` char(36) NOT NULL,
	`resident_user_id` char(36) NOT NULL,
	`status` enum('reserved','cancelled') NOT NULL DEFAULT 'reserved',
	`reserved_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`cancelled_at` datetime(3),
	`active_user_slot_lock` varchar(128),
	CONSTRAINT `facility_reservations_id` PRIMARY KEY(`id`),
	CONSTRAINT `facility_reservations_active_user_slot_lock_unique` UNIQUE(`active_user_slot_lock`)
);
--> statement-breakpoint
CREATE TABLE `facility_slots` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36) NOT NULL,
	`facility_name` varchar(128) NOT NULL,
	`slot_date` varchar(32) NOT NULL,
	`time_range` varchar(64) NOT NULL,
	`capacity` int NOT NULL DEFAULT 1,
	`cancellable_until_iso` varchar(64),
	`status` enum('active','inactive') NOT NULL DEFAULT 'active',
	`created_by_user_id` char(36),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `facility_slots_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `floors` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36) NOT NULL,
	`building_id` char(36) NOT NULL,
	`floor_number` int NOT NULL,
	`label` varchar(64) NOT NULL,
	`is_active` boolean NOT NULL DEFAULT true,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `floors_id` PRIMARY KEY(`id`),
	CONSTRAINT `floors_building_number_uq` UNIQUE(`building_id`,`floor_number`)
);
--> statement-breakpoint
CREATE TABLE `hostel_notices` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36),
	`title` varchar(255) NOT NULL,
	`content` text NOT NULL,
	`audience` enum('all_branch_members','residents_only','staff_only') NOT NULL DEFAULT 'all_branch_members',
	`priority` enum('normal','important','urgent') NOT NULL DEFAULT 'normal',
	`is_pinned` boolean NOT NULL DEFAULT false,
	`expires_on` varchar(32),
	`is_archived` boolean NOT NULL DEFAULT false,
	`published_by_user_id` char(36),
	`published_by_email` varchar(191),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `hostel_notices_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `invoice_adjustments` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36) NOT NULL,
	`invoice_id` char(36) NOT NULL,
	`adjustment_type` enum('manual_charge','manual_discount','manual_credit') NOT NULL,
	`amount` decimal(12,2) NOT NULL,
	`signed_delta` decimal(12,2) NOT NULL,
	`reason` text NOT NULL,
	`created_by_user_id` char(36),
	`created_by_email` varchar(191),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `invoice_adjustments_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `invoices` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36) NOT NULL,
	`invoice_number` varchar(64) NOT NULL,
	`resident_profile_id` char(36) NOT NULL,
	`resident_user_id` char(36) NOT NULL,
	`invoice_type` enum('monthly_rent','admission_fee','security_deposit','utility','other') NOT NULL DEFAULT 'monthly_rent',
	`billing_month` varchar(32),
	`monthly_rent_lock` varchar(128),
	`issue_date` varchar(32) NOT NULL,
	`due_date` varchar(32) NOT NULL,
	`currency` varchar(16) NOT NULL DEFAULT 'NPR',
	`base_amount` decimal(12,2) NOT NULL,
	`adjustment_amount` decimal(12,2) NOT NULL DEFAULT '0.00',
	`total_amount` decimal(12,2) NOT NULL,
	`paid_amount` decimal(12,2) NOT NULL DEFAULT '0.00',
	`balance_due` decimal(12,2) NOT NULL,
	`status` enum('unpaid','partial','paid','void') NOT NULL DEFAULT 'unpaid',
	`notes` text,
	`voided_at` datetime(3),
	`void_reason` text,
	`created_by_user_id` char(36),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `invoices_id` PRIMARY KEY(`id`),
	CONSTRAINT `invoices_monthly_rent_lock_unique` UNIQUE(`monthly_rent_lock`),
	CONSTRAINT `invoices_org_number_uq` UNIQUE(`organization_id`,`invoice_number`)
);
--> statement-breakpoint
CREATE TABLE `kitchen_stock_items` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36) NOT NULL,
	`item_code` varchar(64) NOT NULL,
	`name` varchar(191) NOT NULL,
	`category` enum('grains_pulses','vegetables_fruits','dairy_eggs','spices_oil','meat_protein','beverages','fuel_packaging','other') NOT NULL DEFAULT 'other',
	`unit` varchar(32) NOT NULL DEFAULT 'kg',
	`quantity_on_hand` decimal(12,3) NOT NULL DEFAULT '0.000',
	`reorder_level` decimal(12,3) NOT NULL DEFAULT '5.000',
	`last_unit_cost` decimal(12,2) NOT NULL DEFAULT '0.00',
	`currency` varchar(16) NOT NULL DEFAULT 'NPR',
	`storage_location` varchar(128),
	`notes` text,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `kitchen_stock_items_id` PRIMARY KEY(`id`),
	CONSTRAINT `kitchen_stock_org_code_uq` UNIQUE(`organization_id`,`item_code`)
);
--> statement-breakpoint
CREATE TABLE `kitchen_stock_movements` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36) NOT NULL,
	`stock_item_id` char(36) NOT NULL,
	`movement_type` enum('restock_in','manual_consumption_out','wastage_out','audit_adjustment') NOT NULL,
	`quantity_delta` decimal(12,3) NOT NULL,
	`balance_after` decimal(12,3) NOT NULL,
	`unit_cost` decimal(12,2),
	`reason` text NOT NULL,
	`recorded_by_user_id` char(36),
	`recorded_by_email` varchar(191),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `kitchen_stock_movements_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `laundry_orders` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36) NOT NULL,
	`vendor_id` char(36) NOT NULL,
	`resident_user_id` char(36) NOT NULL,
	`ordered_by_user_id` char(36) NOT NULL,
	`order_code` varchar(64) NOT NULL,
	`wash_kg` int NOT NULL DEFAULT 0,
	`jacket_count` int NOT NULL DEFAULT 0,
	`total_amount` decimal(12,2) NOT NULL,
	`currency` varchar(16) NOT NULL DEFAULT 'NPR',
	`payer_identity` varchar(64) NOT NULL,
	`pickup_handover` varchar(128) NOT NULL,
	`status` enum('requested','picked_up','washing','ready','delivered','cancelled') NOT NULL DEFAULT 'requested',
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `laundry_orders_id` PRIMARY KEY(`id`),
	CONSTRAINT `laundry_orders_org_code_uq` UNIQUE(`organization_id`,`order_code`)
);
--> statement-breakpoint
CREATE TABLE `laundry_vendors` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36) NOT NULL,
	`name` varchar(128) NOT NULL,
	`location` varchar(191) NOT NULL,
	`turnaround_label` varchar(64) NOT NULL DEFAULT '24 Hours',
	`rating` decimal(3,1) NOT NULL DEFAULT '4.5',
	`per_kg_rate` decimal(12,2) NOT NULL,
	`heavy_item_rate` decimal(12,2) NOT NULL,
	`currency` varchar(16) NOT NULL DEFAULT 'NPR',
	`is_active` boolean NOT NULL DEFAULT true,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `laundry_vendors_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `meal_menu_plans` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36) NOT NULL,
	`menu_date` varchar(32) NOT NULL,
	`meal_type` enum('breakfast','lunch','snacks','dinner') NOT NULL,
	`title` varchar(191) NOT NULL,
	`description` text,
	`dietary_tags` varchar(191) NOT NULL DEFAULT 'standard',
	`is_vegetarian` boolean NOT NULL DEFAULT true,
	`is_special` boolean NOT NULL DEFAULT false,
	`notes` text,
	`created_by_user_id` char(36),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `meal_menu_plans_id` PRIMARY KEY(`id`),
	CONSTRAINT `meal_menu_branch_date_type_uq` UNIQUE(`branch_id`,`menu_date`,`meal_type`)
);
--> statement-breakpoint
CREATE TABLE `meal_opt_outs` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36) NOT NULL,
	`resident_user_id` char(36) NOT NULL,
	`meal_date` varchar(32) NOT NULL,
	`meal_type` enum('breakfast','lunch','snacks','dinner') NOT NULL,
	`decision` enum('opted_in','skipped') NOT NULL DEFAULT 'opted_in',
	`reason` text,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `meal_opt_outs_id` PRIMARY KEY(`id`),
	CONSTRAINT `meal_opt_outs_user_date_type_uq` UNIQUE(`organization_id`,`resident_user_id`,`meal_date`,`meal_type`)
);
--> statement-breakpoint
CREATE TABLE `meal_schedules` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36) NOT NULL,
	`meal_type` enum('breakfast','lunch','snacks','dinner') NOT NULL,
	`start_time` varchar(32) NOT NULL,
	`end_time` varchar(32) NOT NULL,
	`cutoff_minutes_before` int NOT NULL DEFAULT 60,
	`is_active` boolean NOT NULL DEFAULT true,
	`notes` text,
	`updated_by_user_id` char(36),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `meal_schedules_id` PRIMARY KEY(`id`),
	CONSTRAINT `meal_schedules_branch_type_uq` UNIQUE(`branch_id`,`meal_type`)
);
--> statement-breakpoint
CREATE TABLE `membership_branch_scopes` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`membership_id` char(36) NOT NULL,
	`branch_id` char(36) NOT NULL,
	`granted_by_user_id` char(36),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `membership_branch_scopes_id` PRIMARY KEY(`id`),
	CONSTRAINT `membership_branch_scopes_uq` UNIQUE(`membership_id`,`branch_id`)
);
--> statement-breakpoint
CREATE TABLE `notifications` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36),
	`recipient_user_id` char(36) NOT NULL,
	`sender_user_id` char(36),
	`category` enum('system','security','governance','billing','operations') NOT NULL DEFAULT 'system',
	`priority` enum('low','normal','high','urgent') NOT NULL DEFAULT 'normal',
	`title` text NOT NULL,
	`message` text NOT NULL,
	`read_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `notifications_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `organization_memberships` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`user_id` char(36) NOT NULL,
	`role` enum('organization_owner','manager','warden','kitchen_staff','resident','guardian') NOT NULL,
	`status` enum('active','suspended','revoked') NOT NULL DEFAULT 'active',
	`granted_by_user_id` char(36),
	`revoked_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `organization_memberships_id` PRIMARY KEY(`id`),
	CONSTRAINT `org_memberships_org_user_uq` UNIQUE(`organization_id`,`user_id`)
);
--> statement-breakpoint
CREATE TABLE `organizations` (
	`id` char(36) NOT NULL,
	`name` varchar(191) NOT NULL,
	`slug` varchar(128) NOT NULL,
	`legal_name` varchar(191),
	`contact_email` varchar(191),
	`contact_phone` varchar(64),
	`timezone` varchar(64) NOT NULL DEFAULT 'Asia/Kathmandu',
	`status` enum('active','suspended','archived') NOT NULL DEFAULT 'active',
	`created_by_user_id` char(36),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `organizations_id` PRIMARY KEY(`id`),
	CONSTRAINT `organizations_slug_unique` UNIQUE(`slug`)
);
--> statement-breakpoint
CREATE TABLE `payment_proof_submissions` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36) NOT NULL,
	`invoice_id` char(36) NOT NULL,
	`resident_user_id` char(36) NOT NULL,
	`submitted_by_user_id` char(36) NOT NULL,
	`payer_label` varchar(128) NOT NULL,
	`reference_id` varchar(128) NOT NULL,
	`amount` decimal(12,2) NOT NULL,
	`currency` varchar(16) NOT NULL DEFAULT 'NPR',
	`secure_file_id` char(36),
	`status` enum('pending_verification','approved','rejected') NOT NULL DEFAULT 'pending_verification',
	`rejection_reason` text,
	`reviewed_by_user_id` char(36),
	`reviewed_at` datetime(3),
	`payment_id` char(36),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `payment_proof_submissions_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `payments` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36) NOT NULL,
	`invoice_id` char(36) NOT NULL,
	`resident_user_id` char(36) NOT NULL,
	`receipt_number` varchar(64) NOT NULL,
	`amount` decimal(12,2) NOT NULL,
	`currency` varchar(16) NOT NULL DEFAULT 'NPR',
	`payment_method` enum('cash','bank_transfer','esewa','khalti','fonepay','card','cheque') NOT NULL DEFAULT 'cash',
	`reference_number` varchar(128),
	`paid_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`notes` text,
	`recorded_by_user_id` char(36),
	`recorded_by_email` varchar(191),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `payments_id` PRIMARY KEY(`id`),
	CONSTRAINT `payments_org_receipt_uq` UNIQUE(`organization_id`,`receipt_number`)
);
--> statement-breakpoint
CREATE TABLE `property_inventory_items` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36) NOT NULL,
	`building_id` char(36),
	`room_id` char(36),
	`asset_tag` varchar(64) NOT NULL,
	`name` varchar(191) NOT NULL,
	`category` varchar(64) NOT NULL,
	`quantity` int NOT NULL DEFAULT 1,
	`unit_cost` decimal(12,2) NOT NULL DEFAULT '0.00',
	`condition` enum('new','good','fair','damaged','retired') NOT NULL DEFAULT 'good',
	`notes` text,
	`updated_by_user_id` char(36),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `property_inventory_items_id` PRIMARY KEY(`id`),
	CONSTRAINT `prop_inv_org_tag_uq` UNIQUE(`organization_id`,`asset_tag`)
);
--> statement-breakpoint
CREATE TABLE `resident_dietary_preferences` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36) NOT NULL,
	`resident_profile_id` char(36) NOT NULL,
	`resident_user_id` char(36) NOT NULL,
	`dietary_type` enum('standard','vegetarian','vegan','halal','jain','gluten_free','custom') NOT NULL DEFAULT 'standard',
	`allergies` text,
	`special_notes` text,
	`default_opt_in` boolean NOT NULL DEFAULT true,
	`updated_by_user_id` char(36),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `resident_dietary_preferences_id` PRIMARY KEY(`id`),
	CONSTRAINT `res_dietary_org_user_uq` UNIQUE(`organization_id`,`resident_user_id`)
);
--> statement-breakpoint
CREATE TABLE `resident_guardian_links` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36) NOT NULL,
	`resident_user_id` char(36) NOT NULL,
	`guardian_user_id` char(36) NOT NULL,
	`relationship_type` varchar(64) NOT NULL,
	`is_primary` boolean NOT NULL DEFAULT true,
	`status` enum('active','revoked') NOT NULL DEFAULT 'active',
	`linked_by_user_id` char(36),
	`revoked_by_user_id` char(36),
	`revoked_at` datetime(3),
	`notes` text,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `resident_guardian_links_id` PRIMARY KEY(`id`),
	CONSTRAINT `res_guard_org_pair_uq` UNIQUE(`organization_id`,`resident_user_id`,`guardian_user_id`)
);
--> statement-breakpoint
CREATE TABLE `resident_leave_requests` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36) NOT NULL,
	`resident_profile_id` char(36) NOT NULL,
	`resident_user_id` char(36) NOT NULL,
	`leave_code` varchar(64) NOT NULL,
	`leave_type` enum('home_visit','medical','academic_official','personal','emergency') NOT NULL DEFAULT 'home_visit',
	`start_date` varchar(32) NOT NULL,
	`end_date` varchar(32) NOT NULL,
	`destination` varchar(191) NOT NULL,
	`reason` text NOT NULL,
	`status` enum('pending','approved','rejected','cancelled','completed') NOT NULL DEFAULT 'pending',
	`reviewed_by_user_id` char(36),
	`reviewed_by_email` varchar(191),
	`reviewed_at` datetime(3),
	`review_notes` text,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `resident_leave_requests_id` PRIMARY KEY(`id`),
	CONSTRAINT `res_leave_org_code_uq` UNIQUE(`organization_id`,`leave_code`)
);
--> statement-breakpoint
CREATE TABLE `resident_lifecycle_events` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36) NOT NULL,
	`resident_user_id` char(36),
	`admission_application_id` char(36),
	`event_type` enum('application_submitted','kyc_updated','application_approved','application_rejected','application_withdrawn','checked_in','bed_transferred','notice_recorded','checked_out','guardian_linked','guardian_revoked') NOT NULL,
	`actor_user_id` char(36),
	`actor_email` varchar(191),
	`summary` text NOT NULL,
	`metadata` json NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `resident_lifecycle_events_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `resident_movement_logs` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36) NOT NULL,
	`resident_profile_id` char(36) NOT NULL,
	`resident_user_id` char(36) NOT NULL,
	`leave_request_id` char(36),
	`destination` varchar(191) NOT NULL,
	`purpose` text NOT NULL,
	`status` enum('out','returned') NOT NULL DEFAULT 'out',
	`departed_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`expected_return_at` datetime(3) NOT NULL,
	`returned_at` datetime(3),
	`logged_out_by_user_id` char(36),
	`logged_out_by_email` varchar(191),
	`logged_in_by_user_id` char(36),
	`logged_in_by_email` varchar(191),
	`notes` text,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `resident_movement_logs_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `resident_profiles` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36) NOT NULL,
	`user_id` char(36) NOT NULL,
	`resident_code` varchar(64) NOT NULL,
	`admission_application_id` char(36),
	`status` enum('onboarding','active','notice_period','checked_out') NOT NULL DEFAULT 'onboarding',
	`gender` varchar(32) NOT NULL DEFAULT 'unspecified',
	`institution_or_employer` varchar(191),
	`emergency_contact_name` varchar(191) NOT NULL,
	`emergency_contact_phone` varchar(64) NOT NULL,
	`id_document_type` varchar(64),
	`id_document_ref` varchar(128),
	`kyc_status` enum('pending','verified','rejected') NOT NULL DEFAULT 'pending',
	`kyc_file_id` char(36),
	`check_in_date` datetime(3),
	`notice_date` datetime(3),
	`expected_check_out_date` varchar(32),
	`checked_out_at` datetime(3),
	`agreed_monthly_rent` decimal(12,2) NOT NULL DEFAULT '0.00',
	`security_deposit_held` decimal(12,2) NOT NULL DEFAULT '0.00',
	`deposit_refunded_amount` decimal(12,2),
	`manual_deduction_amount` decimal(12,2),
	`currency` varchar(16) NOT NULL DEFAULT 'NPR',
	`check_out_notes` text,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `resident_profiles_id` PRIMARY KEY(`id`),
	CONSTRAINT `res_prof_org_user_uq` UNIQUE(`organization_id`,`user_id`),
	CONSTRAINT `res_prof_org_code_uq` UNIQUE(`organization_id`,`resident_code`)
);
--> statement-breakpoint
CREATE TABLE `rooms` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36) NOT NULL,
	`building_id` char(36) NOT NULL,
	`floor_id` char(36) NOT NULL,
	`category_id` char(36) NOT NULL,
	`room_number` varchar(64) NOT NULL,
	`capacity` int NOT NULL,
	`monthly_rent_override` decimal(12,2),
	`status` enum('active','maintenance','inactive') NOT NULL DEFAULT 'active',
	`notes` text,
	`created_by_user_id` char(36),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `rooms_id` PRIMARY KEY(`id`),
	CONSTRAINT `rooms_building_number_uq` UNIQUE(`building_id`,`room_number`)
);
--> statement-breakpoint
CREATE TABLE `secure_files` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36),
	`uploaded_by_user_id` char(36) NOT NULL,
	`subject_user_id` char(36),
	`original_name` varchar(255) NOT NULL,
	`mime_type` varchar(128) NOT NULL,
	`size_bytes` int NOT NULL,
	`storage_key` varchar(191) NOT NULL,
	`category` enum('identity_document','admission_record','billing_document','policy_document','branch_operation') NOT NULL DEFAULT 'identity_document',
	`visibility_scope` enum('org_admin','branch_staff','resident_private','guardian_billing') NOT NULL DEFAULT 'branch_staff',
	`is_archived` boolean NOT NULL DEFAULT false,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `secure_files_id` PRIMARY KEY(`id`),
	CONSTRAINT `secure_files_storage_key_unique` UNIQUE(`storage_key`)
);
--> statement-breakpoint
CREATE TABLE `sos_alerts` (
	`id` char(36) NOT NULL,
	`organization_id` char(36) NOT NULL,
	`branch_id` char(36) NOT NULL,
	`triggered_by_user_id` char(36) NOT NULL,
	`resident_user_id` char(36),
	`category` enum('medical','fire','security_threat','other') NOT NULL,
	`notes` text,
	`status` enum('open','acknowledged','resolved') NOT NULL DEFAULT 'open',
	`acknowledged_by_user_id` char(36),
	`acknowledged_at` datetime(3),
	`resolved_by_user_id` char(36),
	`resolved_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `sos_alerts_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `users` (
	`id` char(36) NOT NULL,
	`uid` varchar(191) NOT NULL,
	`email` varchar(191) NOT NULL,
	`full_name` text NOT NULL,
	`phone` varchar(64),
	`avatar_url` text,
	`is_platform_super_admin` boolean NOT NULL DEFAULT false,
	`is_active` boolean NOT NULL DEFAULT true,
	`token_revoked_after` datetime(3),
	`last_login_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `users_id` PRIMARY KEY(`id`),
	CONSTRAINT `users_uid_unique` UNIQUE(`uid`),
	CONSTRAINT `users_email_unique` UNIQUE(`email`)
);
--> statement-breakpoint
ALTER TABLE `accommodation_categories` ADD CONSTRAINT `accommodation_categories_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `accommodation_categories` ADD CONSTRAINT `accommodation_categories_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `accommodation_categories` ADD CONSTRAINT `accommodation_categories_created_by_user_id_users_id_fk` FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `admission_applications` ADD CONSTRAINT `admission_applications_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `admission_applications` ADD CONSTRAINT `admission_applications_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `admission_applications` ADD CONSTRAINT `admission_applications_applicant_user_id_users_id_fk` FOREIGN KEY (`applicant_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `admission_applications` ADD CONSTRAINT `admission_applications_preferred_category_id_accommodation_categories_id_fk` FOREIGN KEY (`preferred_category_id`) REFERENCES `accommodation_categories`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `admission_applications` ADD CONSTRAINT `admission_applications_kyc_file_id_secure_files_id_fk` FOREIGN KEY (`kyc_file_id`) REFERENCES `secure_files`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `admission_applications` ADD CONSTRAINT `admission_applications_kyc_verified_by_user_id_users_id_fk` FOREIGN KEY (`kyc_verified_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `admission_applications` ADD CONSTRAINT `admission_applications_reviewed_by_user_id_users_id_fk` FOREIGN KEY (`reviewed_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `admission_applications` ADD CONSTRAINT `admission_applications_checked_in_bed_id_beds_id_fk` FOREIGN KEY (`checked_in_bed_id`) REFERENCES `beds`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `admission_applications` ADD CONSTRAINT `admission_applications_created_by_user_id_users_id_fk` FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `attendance_records` ADD CONSTRAINT `attendance_records_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `attendance_records` ADD CONSTRAINT `attendance_records_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `attendance_records` ADD CONSTRAINT `attendance_records_resident_profile_id_resident_profiles_id_fk` FOREIGN KEY (`resident_profile_id`) REFERENCES `resident_profiles`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `attendance_records` ADD CONSTRAINT `attendance_records_resident_user_id_users_id_fk` FOREIGN KEY (`resident_user_id`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `attendance_records` ADD CONSTRAINT `attendance_records_recorded_by_user_id_users_id_fk` FOREIGN KEY (`recorded_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `audit_logs` ADD CONSTRAINT `audit_logs_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `audit_logs` ADD CONSTRAINT `audit_logs_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `audit_logs` ADD CONSTRAINT `audit_logs_actor_user_id_users_id_fk` FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bed_allocations` ADD CONSTRAINT `bed_allocations_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bed_allocations` ADD CONSTRAINT `bed_allocations_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bed_allocations` ADD CONSTRAINT `bed_allocations_bed_id_beds_id_fk` FOREIGN KEY (`bed_id`) REFERENCES `beds`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bed_allocations` ADD CONSTRAINT `bed_allocations_room_id_rooms_id_fk` FOREIGN KEY (`room_id`) REFERENCES `rooms`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bed_allocations` ADD CONSTRAINT `bed_allocations_resident_user_id_users_id_fk` FOREIGN KEY (`resident_user_id`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bed_allocations` ADD CONSTRAINT `bed_allocations_allocated_by_user_id_users_id_fk` FOREIGN KEY (`allocated_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `beds` ADD CONSTRAINT `beds_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `beds` ADD CONSTRAINT `beds_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `beds` ADD CONSTRAINT `beds_room_id_rooms_id_fk` FOREIGN KEY (`room_id`) REFERENCES `rooms`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `beds` ADD CONSTRAINT `beds_current_occupant_user_id_users_id_fk` FOREIGN KEY (`current_occupant_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `branches` ADD CONSTRAINT `branches_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `branches` ADD CONSTRAINT `branches_created_by_user_id_users_id_fk` FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `buildings` ADD CONSTRAINT `buildings_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `buildings` ADD CONSTRAINT `buildings_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `buildings` ADD CONSTRAINT `buildings_created_by_user_id_users_id_fk` FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `expenses` ADD CONSTRAINT `expenses_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `expenses` ADD CONSTRAINT `expenses_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `expenses` ADD CONSTRAINT `expenses_receipt_file_id_secure_files_id_fk` FOREIGN KEY (`receipt_file_id`) REFERENCES `secure_files`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `expenses` ADD CONSTRAINT `expenses_recorded_by_user_id_users_id_fk` FOREIGN KEY (`recorded_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `facility_maintenance_logs` ADD CONSTRAINT `facility_maintenance_logs_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `facility_maintenance_logs` ADD CONSTRAINT `facility_maintenance_logs_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `facility_maintenance_logs` ADD CONSTRAINT `facility_maintenance_logs_building_id_buildings_id_fk` FOREIGN KEY (`building_id`) REFERENCES `buildings`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `facility_maintenance_logs` ADD CONSTRAINT `facility_maintenance_logs_room_id_rooms_id_fk` FOREIGN KEY (`room_id`) REFERENCES `rooms`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `facility_maintenance_logs` ADD CONSTRAINT `facility_maintenance_logs_bed_id_beds_id_fk` FOREIGN KEY (`bed_id`) REFERENCES `beds`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `facility_maintenance_logs` ADD CONSTRAINT `facility_maintenance_logs_asset_item_id_property_inventory_items_id_fk` FOREIGN KEY (`asset_item_id`) REFERENCES `property_inventory_items`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `facility_maintenance_logs` ADD CONSTRAINT `facility_maintenance_logs_reported_by_user_id_users_id_fk` FOREIGN KEY (`reported_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `facility_maintenance_logs` ADD CONSTRAINT `facility_maintenance_logs_resolved_by_user_id_users_id_fk` FOREIGN KEY (`resolved_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `facility_reservations` ADD CONSTRAINT `facility_reservations_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `facility_reservations` ADD CONSTRAINT `facility_reservations_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `facility_reservations` ADD CONSTRAINT `facility_reservations_slot_id_facility_slots_id_fk` FOREIGN KEY (`slot_id`) REFERENCES `facility_slots`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `facility_reservations` ADD CONSTRAINT `facility_reservations_resident_user_id_users_id_fk` FOREIGN KEY (`resident_user_id`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `facility_slots` ADD CONSTRAINT `facility_slots_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `facility_slots` ADD CONSTRAINT `facility_slots_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `facility_slots` ADD CONSTRAINT `facility_slots_created_by_user_id_users_id_fk` FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `floors` ADD CONSTRAINT `floors_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `floors` ADD CONSTRAINT `floors_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `floors` ADD CONSTRAINT `floors_building_id_buildings_id_fk` FOREIGN KEY (`building_id`) REFERENCES `buildings`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `hostel_notices` ADD CONSTRAINT `hostel_notices_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `hostel_notices` ADD CONSTRAINT `hostel_notices_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `hostel_notices` ADD CONSTRAINT `hostel_notices_published_by_user_id_users_id_fk` FOREIGN KEY (`published_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoice_adjustments` ADD CONSTRAINT `invoice_adjustments_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoice_adjustments` ADD CONSTRAINT `invoice_adjustments_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoice_adjustments` ADD CONSTRAINT `invoice_adjustments_invoice_id_invoices_id_fk` FOREIGN KEY (`invoice_id`) REFERENCES `invoices`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoice_adjustments` ADD CONSTRAINT `invoice_adjustments_created_by_user_id_users_id_fk` FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_resident_profile_id_resident_profiles_id_fk` FOREIGN KEY (`resident_profile_id`) REFERENCES `resident_profiles`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_resident_user_id_users_id_fk` FOREIGN KEY (`resident_user_id`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_created_by_user_id_users_id_fk` FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `kitchen_stock_items` ADD CONSTRAINT `kitchen_stock_items_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `kitchen_stock_items` ADD CONSTRAINT `kitchen_stock_items_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `kitchen_stock_movements` ADD CONSTRAINT `kitchen_stock_movements_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `kitchen_stock_movements` ADD CONSTRAINT `kitchen_stock_movements_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `kitchen_stock_movements` ADD CONSTRAINT `kitchen_stock_movements_stock_item_id_kitchen_stock_items_id_fk` FOREIGN KEY (`stock_item_id`) REFERENCES `kitchen_stock_items`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `kitchen_stock_movements` ADD CONSTRAINT `kitchen_stock_movements_recorded_by_user_id_users_id_fk` FOREIGN KEY (`recorded_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `laundry_orders` ADD CONSTRAINT `laundry_orders_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `laundry_orders` ADD CONSTRAINT `laundry_orders_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `laundry_orders` ADD CONSTRAINT `laundry_orders_vendor_id_laundry_vendors_id_fk` FOREIGN KEY (`vendor_id`) REFERENCES `laundry_vendors`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `laundry_orders` ADD CONSTRAINT `laundry_orders_resident_user_id_users_id_fk` FOREIGN KEY (`resident_user_id`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `laundry_orders` ADD CONSTRAINT `laundry_orders_ordered_by_user_id_users_id_fk` FOREIGN KEY (`ordered_by_user_id`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `laundry_vendors` ADD CONSTRAINT `laundry_vendors_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `laundry_vendors` ADD CONSTRAINT `laundry_vendors_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `meal_menu_plans` ADD CONSTRAINT `meal_menu_plans_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `meal_menu_plans` ADD CONSTRAINT `meal_menu_plans_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `meal_menu_plans` ADD CONSTRAINT `meal_menu_plans_created_by_user_id_users_id_fk` FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `meal_opt_outs` ADD CONSTRAINT `meal_opt_outs_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `meal_opt_outs` ADD CONSTRAINT `meal_opt_outs_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `meal_opt_outs` ADD CONSTRAINT `meal_opt_outs_resident_user_id_users_id_fk` FOREIGN KEY (`resident_user_id`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `meal_schedules` ADD CONSTRAINT `meal_schedules_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `meal_schedules` ADD CONSTRAINT `meal_schedules_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `meal_schedules` ADD CONSTRAINT `meal_schedules_updated_by_user_id_users_id_fk` FOREIGN KEY (`updated_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `membership_branch_scopes` ADD CONSTRAINT `membership_branch_scopes_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `membership_branch_scopes` ADD CONSTRAINT `membership_branch_scopes_membership_id_organization_memberships_id_fk` FOREIGN KEY (`membership_id`) REFERENCES `organization_memberships`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `membership_branch_scopes` ADD CONSTRAINT `membership_branch_scopes_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `membership_branch_scopes` ADD CONSTRAINT `membership_branch_scopes_granted_by_user_id_users_id_fk` FOREIGN KEY (`granted_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `notifications` ADD CONSTRAINT `notifications_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `notifications` ADD CONSTRAINT `notifications_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `notifications` ADD CONSTRAINT `notifications_recipient_user_id_users_id_fk` FOREIGN KEY (`recipient_user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `notifications` ADD CONSTRAINT `notifications_sender_user_id_users_id_fk` FOREIGN KEY (`sender_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `organization_memberships` ADD CONSTRAINT `organization_memberships_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `organization_memberships` ADD CONSTRAINT `organization_memberships_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `organization_memberships` ADD CONSTRAINT `organization_memberships_granted_by_user_id_users_id_fk` FOREIGN KEY (`granted_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `organizations` ADD CONSTRAINT `organizations_created_by_user_id_users_id_fk` FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payment_proof_submissions` ADD CONSTRAINT `payment_proof_submissions_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payment_proof_submissions` ADD CONSTRAINT `payment_proof_submissions_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payment_proof_submissions` ADD CONSTRAINT `payment_proof_submissions_invoice_id_invoices_id_fk` FOREIGN KEY (`invoice_id`) REFERENCES `invoices`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payment_proof_submissions` ADD CONSTRAINT `payment_proof_submissions_resident_user_id_users_id_fk` FOREIGN KEY (`resident_user_id`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payment_proof_submissions` ADD CONSTRAINT `payment_proof_submissions_submitted_by_user_id_users_id_fk` FOREIGN KEY (`submitted_by_user_id`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payment_proof_submissions` ADD CONSTRAINT `payment_proof_submissions_secure_file_id_secure_files_id_fk` FOREIGN KEY (`secure_file_id`) REFERENCES `secure_files`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payment_proof_submissions` ADD CONSTRAINT `payment_proof_submissions_reviewed_by_user_id_users_id_fk` FOREIGN KEY (`reviewed_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payment_proof_submissions` ADD CONSTRAINT `payment_proof_submissions_payment_id_payments_id_fk` FOREIGN KEY (`payment_id`) REFERENCES `payments`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payments` ADD CONSTRAINT `payments_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payments` ADD CONSTRAINT `payments_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payments` ADD CONSTRAINT `payments_invoice_id_invoices_id_fk` FOREIGN KEY (`invoice_id`) REFERENCES `invoices`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payments` ADD CONSTRAINT `payments_resident_user_id_users_id_fk` FOREIGN KEY (`resident_user_id`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payments` ADD CONSTRAINT `payments_recorded_by_user_id_users_id_fk` FOREIGN KEY (`recorded_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `property_inventory_items` ADD CONSTRAINT `property_inventory_items_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `property_inventory_items` ADD CONSTRAINT `property_inventory_items_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `property_inventory_items` ADD CONSTRAINT `property_inventory_items_building_id_buildings_id_fk` FOREIGN KEY (`building_id`) REFERENCES `buildings`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `property_inventory_items` ADD CONSTRAINT `property_inventory_items_room_id_rooms_id_fk` FOREIGN KEY (`room_id`) REFERENCES `rooms`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `property_inventory_items` ADD CONSTRAINT `property_inventory_items_updated_by_user_id_users_id_fk` FOREIGN KEY (`updated_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_dietary_preferences` ADD CONSTRAINT `resident_dietary_preferences_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_dietary_preferences` ADD CONSTRAINT `resident_dietary_preferences_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_dietary_preferences` ADD CONSTRAINT `resident_dietary_preferences_resident_profile_id_resident_profiles_id_fk` FOREIGN KEY (`resident_profile_id`) REFERENCES `resident_profiles`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_dietary_preferences` ADD CONSTRAINT `resident_dietary_preferences_resident_user_id_users_id_fk` FOREIGN KEY (`resident_user_id`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_dietary_preferences` ADD CONSTRAINT `resident_dietary_preferences_updated_by_user_id_users_id_fk` FOREIGN KEY (`updated_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_guardian_links` ADD CONSTRAINT `resident_guardian_links_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_guardian_links` ADD CONSTRAINT `resident_guardian_links_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_guardian_links` ADD CONSTRAINT `resident_guardian_links_resident_user_id_users_id_fk` FOREIGN KEY (`resident_user_id`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_guardian_links` ADD CONSTRAINT `resident_guardian_links_guardian_user_id_users_id_fk` FOREIGN KEY (`guardian_user_id`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_guardian_links` ADD CONSTRAINT `resident_guardian_links_linked_by_user_id_users_id_fk` FOREIGN KEY (`linked_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_guardian_links` ADD CONSTRAINT `resident_guardian_links_revoked_by_user_id_users_id_fk` FOREIGN KEY (`revoked_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_leave_requests` ADD CONSTRAINT `resident_leave_requests_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_leave_requests` ADD CONSTRAINT `resident_leave_requests_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_leave_requests` ADD CONSTRAINT `resident_leave_requests_resident_profile_id_resident_profiles_id_fk` FOREIGN KEY (`resident_profile_id`) REFERENCES `resident_profiles`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_leave_requests` ADD CONSTRAINT `resident_leave_requests_resident_user_id_users_id_fk` FOREIGN KEY (`resident_user_id`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_leave_requests` ADD CONSTRAINT `resident_leave_requests_reviewed_by_user_id_users_id_fk` FOREIGN KEY (`reviewed_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_lifecycle_events` ADD CONSTRAINT `resident_lifecycle_events_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_lifecycle_events` ADD CONSTRAINT `resident_lifecycle_events_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_lifecycle_events` ADD CONSTRAINT `resident_lifecycle_events_resident_user_id_users_id_fk` FOREIGN KEY (`resident_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_lifecycle_events` ADD CONSTRAINT `resident_lifecycle_events_admission_application_id_admission_applications_id_fk` FOREIGN KEY (`admission_application_id`) REFERENCES `admission_applications`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_lifecycle_events` ADD CONSTRAINT `resident_lifecycle_events_actor_user_id_users_id_fk` FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_movement_logs` ADD CONSTRAINT `resident_movement_logs_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_movement_logs` ADD CONSTRAINT `resident_movement_logs_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_movement_logs` ADD CONSTRAINT `resident_movement_logs_resident_profile_id_resident_profiles_id_fk` FOREIGN KEY (`resident_profile_id`) REFERENCES `resident_profiles`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_movement_logs` ADD CONSTRAINT `resident_movement_logs_resident_user_id_users_id_fk` FOREIGN KEY (`resident_user_id`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_movement_logs` ADD CONSTRAINT `resident_movement_logs_leave_request_id_resident_leave_requests_id_fk` FOREIGN KEY (`leave_request_id`) REFERENCES `resident_leave_requests`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_movement_logs` ADD CONSTRAINT `resident_movement_logs_logged_out_by_user_id_users_id_fk` FOREIGN KEY (`logged_out_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_movement_logs` ADD CONSTRAINT `resident_movement_logs_logged_in_by_user_id_users_id_fk` FOREIGN KEY (`logged_in_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_profiles` ADD CONSTRAINT `resident_profiles_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_profiles` ADD CONSTRAINT `resident_profiles_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_profiles` ADD CONSTRAINT `resident_profiles_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_profiles` ADD CONSTRAINT `resident_profiles_admission_application_id_admission_applications_id_fk` FOREIGN KEY (`admission_application_id`) REFERENCES `admission_applications`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_profiles` ADD CONSTRAINT `resident_profiles_kyc_file_id_secure_files_id_fk` FOREIGN KEY (`kyc_file_id`) REFERENCES `secure_files`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `rooms` ADD CONSTRAINT `rooms_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `rooms` ADD CONSTRAINT `rooms_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `rooms` ADD CONSTRAINT `rooms_building_id_buildings_id_fk` FOREIGN KEY (`building_id`) REFERENCES `buildings`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `rooms` ADD CONSTRAINT `rooms_floor_id_floors_id_fk` FOREIGN KEY (`floor_id`) REFERENCES `floors`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `rooms` ADD CONSTRAINT `rooms_category_id_accommodation_categories_id_fk` FOREIGN KEY (`category_id`) REFERENCES `accommodation_categories`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `rooms` ADD CONSTRAINT `rooms_created_by_user_id_users_id_fk` FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `secure_files` ADD CONSTRAINT `secure_files_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `secure_files` ADD CONSTRAINT `secure_files_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `secure_files` ADD CONSTRAINT `secure_files_uploaded_by_user_id_users_id_fk` FOREIGN KEY (`uploaded_by_user_id`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `secure_files` ADD CONSTRAINT `secure_files_subject_user_id_users_id_fk` FOREIGN KEY (`subject_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `sos_alerts` ADD CONSTRAINT `sos_alerts_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `sos_alerts` ADD CONSTRAINT `sos_alerts_branch_id_branches_id_fk` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `sos_alerts` ADD CONSTRAINT `sos_alerts_triggered_by_user_id_users_id_fk` FOREIGN KEY (`triggered_by_user_id`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `sos_alerts` ADD CONSTRAINT `sos_alerts_resident_user_id_users_id_fk` FOREIGN KEY (`resident_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `sos_alerts` ADD CONSTRAINT `sos_alerts_acknowledged_by_user_id_users_id_fk` FOREIGN KEY (`acknowledged_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `sos_alerts` ADD CONSTRAINT `sos_alerts_resolved_by_user_id_users_id_fk` FOREIGN KEY (`resolved_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `accom_cat_org_branch_idx` ON `accommodation_categories` (`organization_id`,`branch_id`);--> statement-breakpoint
CREATE INDEX `adm_app_org_branch_status_idx` ON `admission_applications` (`organization_id`,`branch_id`,`status`);--> statement-breakpoint
CREATE INDEX `adm_app_email_idx` ON `admission_applications` (`organization_id`,`applicant_email`);--> statement-breakpoint
CREATE INDEX `attendance_org_branch_date_idx` ON `attendance_records` (`organization_id`,`branch_id`,`attendance_date`);--> statement-breakpoint
CREATE INDEX `audit_logs_org_created_idx` ON `audit_logs` (`organization_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `audit_logs_actor_created_idx` ON `audit_logs` (`actor_user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `audit_logs_action_outcome_idx` ON `audit_logs` (`action`,`outcome`);--> statement-breakpoint
CREATE INDEX `bed_allocations_org_branch_idx` ON `bed_allocations` (`organization_id`,`branch_id`);--> statement-breakpoint
CREATE INDEX `bed_allocations_bed_status_idx` ON `bed_allocations` (`bed_id`,`status`);--> statement-breakpoint
CREATE INDEX `beds_org_branch_status_idx` ON `beds` (`organization_id`,`branch_id`,`status`);--> statement-breakpoint
CREATE INDEX `beds_room_idx` ON `beds` (`room_id`);--> statement-breakpoint
CREATE INDEX `branches_org_status_idx` ON `branches` (`organization_id`,`status`);--> statement-breakpoint
CREATE INDEX `branches_org_created_idx` ON `branches` (`organization_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `buildings_org_branch_idx` ON `buildings` (`organization_id`,`branch_id`);--> statement-breakpoint
CREATE INDEX `expenses_org_branch_date_idx` ON `expenses` (`organization_id`,`branch_id`,`expense_date`);--> statement-breakpoint
CREATE INDEX `expenses_category_idx` ON `expenses` (`organization_id`,`category`);--> statement-breakpoint
CREATE INDEX `maint_org_branch_status_idx` ON `facility_maintenance_logs` (`organization_id`,`branch_id`,`status`);--> statement-breakpoint
CREATE INDEX `fac_res_slot_status_idx` ON `facility_reservations` (`slot_id`,`status`);--> statement-breakpoint
CREATE INDEX `fac_res_user_idx` ON `facility_reservations` (`organization_id`,`resident_user_id`);--> statement-breakpoint
CREATE INDEX `fac_slots_org_branch_date_idx` ON `facility_slots` (`organization_id`,`branch_id`,`slot_date`);--> statement-breakpoint
CREATE INDEX `floors_org_branch_idx` ON `floors` (`organization_id`,`branch_id`);--> statement-breakpoint
CREATE INDEX `notices_org_branch_idx` ON `hostel_notices` (`organization_id`,`branch_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `notices_org_audience_idx` ON `hostel_notices` (`organization_id`,`audience`,`is_archived`);--> statement-breakpoint
CREATE INDEX `inv_adj_invoice_idx` ON `invoice_adjustments` (`invoice_id`);--> statement-breakpoint
CREATE INDEX `inv_adj_org_idx` ON `invoice_adjustments` (`organization_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `invoices_org_branch_status_idx` ON `invoices` (`organization_id`,`branch_id`,`status`);--> statement-breakpoint
CREATE INDEX `invoices_resident_idx` ON `invoices` (`organization_id`,`resident_user_id`);--> statement-breakpoint
CREATE INDEX `invoices_billing_month_idx` ON `invoices` (`organization_id`,`billing_month`);--> statement-breakpoint
CREATE INDEX `kitchen_stock_org_branch_idx` ON `kitchen_stock_items` (`organization_id`,`branch_id`);--> statement-breakpoint
CREATE INDEX `kitchen_mov_item_idx` ON `kitchen_stock_movements` (`stock_item_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `kitchen_mov_org_branch_idx` ON `kitchen_stock_movements` (`organization_id`,`branch_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `laundry_orders_org_branch_idx` ON `laundry_orders` (`organization_id`,`branch_id`,`status`);--> statement-breakpoint
CREATE INDEX `laundry_orders_resident_idx` ON `laundry_orders` (`organization_id`,`resident_user_id`);--> statement-breakpoint
CREATE INDEX `laundry_vendors_org_branch_idx` ON `laundry_vendors` (`organization_id`,`branch_id`,`is_active`);--> statement-breakpoint
CREATE INDEX `meal_menu_org_date_idx` ON `meal_menu_plans` (`organization_id`,`menu_date`);--> statement-breakpoint
CREATE INDEX `meal_opt_outs_branch_date_idx` ON `meal_opt_outs` (`organization_id`,`branch_id`,`meal_date`);--> statement-breakpoint
CREATE INDEX `meal_schedules_org_branch_idx` ON `meal_schedules` (`organization_id`,`branch_id`);--> statement-breakpoint
CREATE INDEX `membership_branch_scopes_org_branch_idx` ON `membership_branch_scopes` (`organization_id`,`branch_id`);--> statement-breakpoint
CREATE INDEX `notifications_recipient_created_idx` ON `notifications` (`recipient_user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `notifications_org_branch_idx` ON `notifications` (`organization_id`,`branch_id`);--> statement-breakpoint
CREATE INDEX `org_memberships_org_role_idx` ON `organization_memberships` (`organization_id`,`role`);--> statement-breakpoint
CREATE INDEX `org_memberships_user_status_idx` ON `organization_memberships` (`user_id`,`status`);--> statement-breakpoint
CREATE INDEX `organizations_status_idx` ON `organizations` (`status`);--> statement-breakpoint
CREATE INDEX `organizations_created_at_idx` ON `organizations` (`created_at`);--> statement-breakpoint
CREATE INDEX `pay_proofs_org_branch_status_idx` ON `payment_proof_submissions` (`organization_id`,`branch_id`,`status`);--> statement-breakpoint
CREATE INDEX `pay_proofs_invoice_idx` ON `payment_proof_submissions` (`invoice_id`);--> statement-breakpoint
CREATE INDEX `pay_proofs_resident_idx` ON `payment_proof_submissions` (`organization_id`,`resident_user_id`);--> statement-breakpoint
CREATE INDEX `payments_org_branch_idx` ON `payments` (`organization_id`,`branch_id`,`paid_at`);--> statement-breakpoint
CREATE INDEX `payments_invoice_idx` ON `payments` (`invoice_id`);--> statement-breakpoint
CREATE INDEX `payments_resident_idx` ON `payments` (`organization_id`,`resident_user_id`);--> statement-breakpoint
CREATE INDEX `prop_inv_org_branch_idx` ON `property_inventory_items` (`organization_id`,`branch_id`);--> statement-breakpoint
CREATE INDEX `prop_inv_room_idx` ON `property_inventory_items` (`room_id`);--> statement-breakpoint
CREATE INDEX `res_dietary_org_branch_idx` ON `resident_dietary_preferences` (`organization_id`,`branch_id`);--> statement-breakpoint
CREATE INDEX `res_guard_guardian_idx` ON `resident_guardian_links` (`organization_id`,`guardian_user_id`,`status`);--> statement-breakpoint
CREATE INDEX `res_guard_resident_idx` ON `resident_guardian_links` (`organization_id`,`resident_user_id`,`status`);--> statement-breakpoint
CREATE INDEX `res_leave_org_branch_status_idx` ON `resident_leave_requests` (`organization_id`,`branch_id`,`status`);--> statement-breakpoint
CREATE INDEX `res_leave_resident_idx` ON `resident_leave_requests` (`organization_id`,`resident_user_id`);--> statement-breakpoint
CREATE INDEX `res_life_org_created_idx` ON `resident_lifecycle_events` (`organization_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `res_life_resident_idx` ON `resident_lifecycle_events` (`organization_id`,`resident_user_id`);--> statement-breakpoint
CREATE INDEX `movement_org_branch_status_idx` ON `resident_movement_logs` (`organization_id`,`branch_id`,`status`);--> statement-breakpoint
CREATE INDEX `movement_org_res_idx` ON `resident_movement_logs` (`organization_id`,`resident_user_id`);--> statement-breakpoint
CREATE INDEX `res_prof_org_branch_status_idx` ON `resident_profiles` (`organization_id`,`branch_id`,`status`);--> statement-breakpoint
CREATE INDEX `rooms_org_branch_idx` ON `rooms` (`organization_id`,`branch_id`);--> statement-breakpoint
CREATE INDEX `rooms_floor_idx` ON `rooms` (`floor_id`);--> statement-breakpoint
CREATE INDEX `secure_files_org_branch_idx` ON `secure_files` (`organization_id`,`branch_id`);--> statement-breakpoint
CREATE INDEX `secure_files_org_created_idx` ON `secure_files` (`organization_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `secure_files_subject_idx` ON `secure_files` (`subject_user_id`);--> statement-breakpoint
CREATE INDEX `sos_alerts_org_branch_status_idx` ON `sos_alerts` (`organization_id`,`branch_id`,`status`);--> statement-breakpoint
CREATE INDEX `sos_alerts_user_idx` ON `sos_alerts` (`organization_id`,`triggered_by_user_id`);--> statement-breakpoint
CREATE INDEX `users_active_idx` ON `users` (`is_active`);