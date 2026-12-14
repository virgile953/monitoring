CREATE TABLE `agent_configuration_defaults` (
	`id` text PRIMARY KEY NOT NULL,
	`settings` text DEFAULT '{}' NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_by` text
);
--> statement-breakpoint
CREATE TABLE `agent_configuration_profiles` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`settings` text DEFAULT '{}' NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`created_by` text,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_by` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_configuration_profiles_name_idx` ON `agent_configuration_profiles` (`name`);--> statement-breakpoint
CREATE INDEX `agent_configuration_profiles_updated_idx` ON `agent_configuration_profiles` (`updated_at`);--> statement-breakpoint
CREATE TABLE `agent_configuration_machines` (
	`machine_id` text PRIMARY KEY NOT NULL,
	`mode` text DEFAULT 'local' NOT NULL,
	`profile_id` text,
	`overrides` text DEFAULT '{}' NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`generation` text NOT NULL,
	`desired_revision` integer DEFAULT 0 NOT NULL,
	`desired_digest` text,
	`desired_config` text,
	`applied_revision` integer,
	`applied_generation` text,
	`applied_digest` text,
	`applied_config` text,
	`applied_at` integer,
	`applied_status` text,
	`applied_reason_code` text,
	`applied_limitations` text,
	`reported_supported_collectors` text,
	`reported_active_collectors` text,
	`delivery_status` text DEFAULT 'local' NOT NULL,
	`last_attempt_at` integer,
	`last_failure_code` text,
	`last_failure_revision` integer,
	`last_failure_at` integer,
	`retry_count` integer DEFAULT 0 NOT NULL,
	`next_retry_at` integer,
	`last_ack_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_by` text,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `agent_configuration_machines_profile_idx` ON `agent_configuration_machines` (`profile_id`);--> statement-breakpoint
CREATE INDEX `agent_configuration_machines_delivery_idx` ON `agent_configuration_machines` (`delivery_status`,`next_retry_at`);--> statement-breakpoint
CREATE TABLE `agent_configuration_revisions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`machine_id` text NOT NULL,
	`revision` integer NOT NULL,
	`generation` text NOT NULL,
	`mode` text NOT NULL,
	`digest` text NOT NULL,
	`schema_version` integer DEFAULT 1 NOT NULL,
	`effective_config` text,
	`previous_revision` integer,
	`previous_digest` text,
	`source` text NOT NULL,
	`action` text NOT NULL,
	`actor_type` text DEFAULT 'system' NOT NULL,
	`actor_id` text,
	`profile_id` text,
	`reason` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_configuration_revisions_machine_revision_idx` ON `agent_configuration_revisions` (`machine_id`,`revision`);--> statement-breakpoint
CREATE INDEX `agent_configuration_revisions_machine_created_idx` ON `agent_configuration_revisions` (`machine_id`,`created_at`);
