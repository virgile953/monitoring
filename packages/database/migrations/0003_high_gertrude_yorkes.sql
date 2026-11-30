CREATE TABLE `agent_commands` (
	`id` text PRIMARY KEY NOT NULL,
	`machine_id` text NOT NULL,
	`job_id` text,
	`kind` text NOT NULL,
	`payload` text DEFAULT '{}' NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`result` text,
	`error` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`sent_at` integer,
	`completed_at` integer,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`job_id`) REFERENCES `provisioning_jobs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `agent_commands_pending_idx` ON `agent_commands` (`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `agent_commands_machine_idx` ON `agent_commands` (`machine_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `latency_current` (
	`source_machine_id` text NOT NULL,
	`target_machine_id` text NOT NULL,
	`transport` text NOT NULL,
	`method` text NOT NULL,
	`address` text NOT NULL,
	`observed_at` integer NOT NULL,
	`received_at` integer NOT NULL,
	`min_rtt_ms` real,
	`avg_rtt_ms` real,
	`max_rtt_ms` real,
	`jitter_ms` real,
	`packet_loss_pct` real,
	`probe_count` integer DEFAULT 0 NOT NULL,
	`success_count` integer DEFAULT 0 NOT NULL,
	`reachable` integer DEFAULT false NOT NULL,
	`direct_connection` integer,
	`relayed` integer,
	`error` text,
	`last_success_at` integer,
	`last_attempt_at` integer,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	PRIMARY KEY(`source_machine_id`, `target_machine_id`, `method`, `address`),
	FOREIGN KEY (`source_machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`target_machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `latency_current_pair_idx` ON `latency_current` (`source_machine_id`,`target_machine_id`);--> statement-breakpoint
CREATE TABLE `latency_measurements` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`source_machine_id` text NOT NULL,
	`target_machine_id` text NOT NULL,
	`transport` text NOT NULL,
	`method` text NOT NULL,
	`address` text NOT NULL,
	`observed_at` integer NOT NULL,
	`received_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`min_rtt_ms` real,
	`avg_rtt_ms` real,
	`max_rtt_ms` real,
	`jitter_ms` real,
	`packet_loss_pct` real,
	`probe_count` integer DEFAULT 0 NOT NULL,
	`success_count` integer DEFAULT 0 NOT NULL,
	`reachable` integer DEFAULT false NOT NULL,
	`direct_connection` integer,
	`relayed` integer,
	`error` text,
	`session_id` text,
	FOREIGN KEY (`source_machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`target_machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `latency_measurement_unique` ON `latency_measurements` (`source_machine_id`,`target_machine_id`,`method`,`address`,`observed_at`);--> statement-breakpoint
CREATE INDEX `latency_measurements_pair_idx` ON `latency_measurements` (`source_machine_id`,`target_machine_id`,`observed_at`);--> statement-breakpoint
CREATE INDEX `latency_measurements_time_idx` ON `latency_measurements` (`observed_at`);--> statement-breakpoint
CREATE TABLE `latency_rollups` (
	`source_machine_id` text NOT NULL,
	`target_machine_id` text NOT NULL,
	`transport` text NOT NULL,
	`method` text NOT NULL,
	`resolution` text NOT NULL,
	`bucket` integer NOT NULL,
	`min_rtt_ms` real,
	`avg_rtt_ms` real,
	`max_rtt_ms` real,
	`jitter_ms` real,
	`packet_loss_pct` real,
	`probe_count` integer DEFAULT 0 NOT NULL,
	`success_count` integer DEFAULT 0 NOT NULL,
	`reachable_count` integer DEFAULT 0 NOT NULL,
	`sample_count` integer DEFAULT 0 NOT NULL,
	`coverage_ms` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`source_machine_id`, `target_machine_id`, `method`, `resolution`, `bucket`)
);
--> statement-breakpoint
CREATE INDEX `latency_rollups_bucket_idx` ON `latency_rollups` (`resolution`,`bucket`);--> statement-breakpoint
CREATE TABLE `latency_targets` (
	`id` text PRIMARY KEY NOT NULL,
	`source_machine_id` text NOT NULL,
	`target_machine_id` text NOT NULL,
	`transport` text NOT NULL,
	`address` text NOT NULL,
	`method` text NOT NULL,
	`port` integer,
	`enabled` integer DEFAULT true NOT NULL,
	`created_by` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`source_machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`target_machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `latency_targets_unique` ON `latency_targets` (`source_machine_id`,`target_machine_id`,`address`,`method`);--> statement-breakpoint
CREATE INDEX `latency_targets_source_idx` ON `latency_targets` (`source_machine_id`,`enabled`);--> statement-breakpoint
CREATE TABLE `machine_action_allowlist` (
	`id` text PRIMARY KEY NOT NULL,
	`machine_id` text NOT NULL,
	`kind` text NOT NULL,
	`target` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`config` text DEFAULT '{}' NOT NULL,
	`created_by` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `machine_action_target_unique` ON `machine_action_allowlist` (`machine_id`,`kind`,`target`);--> statement-breakpoint
CREATE TABLE `maintenance_suppressions` (
	`id` text PRIMARY KEY NOT NULL,
	`machine_id` text NOT NULL,
	`job_id` text,
	`reason` text NOT NULL,
	`until` integer NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`released_at` integer,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`job_id`) REFERENCES `provisioning_jobs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `maintenance_suppressions_active_idx` ON `maintenance_suppressions` (`machine_id`,`until`);--> statement-breakpoint
CREATE TABLE `rollouts` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`status` text DEFAULT 'running' NOT NULL,
	`release_id` text,
	`options` text DEFAULT '{}' NOT NULL,
	`created_by` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`started_at` integer,
	`finished_at` integer,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`release_id`) REFERENCES `agent_releases`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `rollouts_status_idx` ON `rollouts` (`status`,`created_at`);--> statement-breakpoint
CREATE TABLE `wol_targets` (
	`machine_id` text PRIMARY KEY NOT NULL,
	`mac_address` text NOT NULL,
	`broadcast_address` text NOT NULL,
	`network` text DEFAULT 'lan' NOT NULL,
	`relay_machine_id` text,
	`verify_timeout_seconds` integer DEFAULT 180 NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`created_by` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`relay_machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
ALTER TABLE `machines` ADD `agent_previous_version` text;--> statement-breakpoint
ALTER TABLE `machines` ADD `management_enabled` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `machines` ADD `management_network` text;--> statement-breakpoint
ALTER TABLE `machines` ADD `passwordless_sudo` integer;--> statement-breakpoint
ALTER TABLE `machines` ADD `ssh_last_checked_at` integer;--> statement-breakpoint
ALTER TABLE `machines` ADD `ssh_last_success_at` integer;--> statement-breakpoint
ALTER TABLE `machines` ADD `management_capabilities` text;--> statement-breakpoint
ALTER TABLE `provisioning_jobs` ADD `previous_release_id` text;--> statement-breakpoint
ALTER TABLE `provisioning_jobs` ADD `action` text;--> statement-breakpoint
ALTER TABLE `provisioning_jobs` ADD `params` text DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE `provisioning_jobs` ADD `rollout_id` text;--> statement-breakpoint
ALTER TABLE `provisioning_jobs` ADD `deferred_until` integer;--> statement-breakpoint
ALTER TABLE `provisioning_jobs` ADD `idempotency_key` text;--> statement-breakpoint
CREATE INDEX `provisioning_jobs_machine_idx` ON `provisioning_jobs` (`machine_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `provisioning_jobs_rollout_idx` ON `provisioning_jobs` (`rollout_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `provisioning_jobs_idempotency_unique` ON `provisioning_jobs` (`idempotency_key`);