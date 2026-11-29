CREATE TABLE `account` (
	`id` text PRIMARY KEY NOT NULL,
	`accountId` text NOT NULL,
	`providerId` text NOT NULL,
	`userId` text NOT NULL,
	`accessToken` text,
	`refreshToken` text,
	`idToken` text,
	`accessTokenExpiresAt` integer,
	`refreshTokenExpiresAt` integer,
	`scope` text,
	`password` text,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `account_user_idx` ON `account` (`userId`);--> statement-breakpoint
CREATE TABLE `agent_releases` (
	`id` text PRIMARY KEY NOT NULL,
	`version` text NOT NULL,
	`arch` text NOT NULL,
	`checksum` text NOT NULL,
	`size_bytes` integer DEFAULT 0 NOT NULL,
	`protocol_version` integer NOT NULL,
	`build_timestamp` integer NOT NULL,
	`notes` text,
	`channel` text DEFAULT 'stable' NOT NULL,
	`artifact_path` text NOT NULL,
	`manifest` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_releases_version_arch_unique` ON `agent_releases` (`version`,`arch`);--> statement-breakpoint
CREATE TABLE `agent_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`machine_id` text NOT NULL,
	`session_id` text NOT NULL,
	`boot_id` text NOT NULL,
	`agent_version` text NOT NULL,
	`protocol_version` integer NOT NULL,
	`started_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL,
	`ended_at` integer,
	`end_reason` text,
	`last_sequence` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_sessions_session_unique` ON `agent_sessions` (`session_id`);--> statement-breakpoint
CREATE INDEX `agent_sessions_machine_idx` ON `agent_sessions` (`machine_id`,`started_at`);--> statement-breakpoint
CREATE TABLE `aggregation_state` (
	`key` text PRIMARY KEY NOT NULL,
	`last_bucket_start` integer DEFAULT 0 NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `alert_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`severity` text DEFAULT 'warning' NOT NULL,
	`threshold` real,
	`comparator` text DEFAULT 'gt' NOT NULL,
	`duration_seconds` integer DEFAULT 300 NOT NULL,
	`cooldown_seconds` integer DEFAULT 900 NOT NULL,
	`recovery_threshold` real,
	`machine_selector` text DEFAULT '{}' NOT NULL,
	`maintenance_windows` text DEFAULT '[]' NOT NULL,
	`destination_ids` text DEFAULT '[]' NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `alert_rules_kind_idx` ON `alert_rules` (`kind`);--> statement-breakpoint
CREATE TABLE `app_settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_by` text
);
--> statement-breakpoint
CREATE TABLE `audit_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`actor_type` text NOT NULL,
	`actor_id` text,
	`action` text NOT NULL,
	`target_type` text,
	`target_id` text,
	`ip` text,
	`details` text
);
--> statement-breakpoint
CREATE INDEX `audit_events_time_idx` ON `audit_events` (`at`);--> statement-breakpoint
CREATE INDEX `audit_events_action_idx` ON `audit_events` (`action`);--> statement-breakpoint
CREATE TABLE `availability_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`machine_id` text NOT NULL,
	`type` text NOT NULL,
	`from_status` text,
	`to_status` text,
	`at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`details` text,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `availability_events_machine_time_idx` ON `availability_events` (`machine_id`,`at`);--> statement-breakpoint
CREATE TABLE `backups` (
	`id` text PRIMARY KEY NOT NULL,
	`path` text NOT NULL,
	`size_bytes` integer DEFAULT 0 NOT NULL,
	`checksum` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`trigger` text DEFAULT 'scheduled' NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`verified_at` integer,
	`error` text
);
--> statement-breakpoint
CREATE INDEX `backups_time_idx` ON `backups` (`created_at`);--> statement-breakpoint
CREATE TABLE `containers` (
	`machine_id` text NOT NULL,
	`container_id` text NOT NULL,
	`name` text NOT NULL,
	`image` text NOT NULL,
	`state` text NOT NULL,
	`status` text NOT NULL,
	`health` text,
	`restart_count` integer DEFAULT 0 NOT NULL,
	`cpu_pct` real,
	`memory_bytes` integer,
	`memory_limit_bytes` integer,
	`network_rx_bytes` integer,
	`network_tx_bytes` integer,
	`block_read_bytes` integer,
	`block_write_bytes` integer,
	`created_at` integer,
	`started_at` integer,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	PRIMARY KEY(`machine_id`, `container_id`),
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `containers_state_idx` ON `containers` (`state`);--> statement-breakpoint
CREATE TABLE `disk_io_samples` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`machine_id` text NOT NULL,
	`snapshot_sequence` integer NOT NULL,
	`observed_at` integer NOT NULL,
	`device` text NOT NULL,
	`read_bytes` integer NOT NULL,
	`write_bytes` integer NOT NULL,
	`read_ops` integer NOT NULL,
	`write_ops` integer NOT NULL,
	`utilization_pct` real,
	`latency_ms` real,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `disk_io_machine_time_idx` ON `disk_io_samples` (`machine_id`,`observed_at`);--> statement-breakpoint
CREATE TABLE `enrollment_tokens` (
	`id` text PRIMARY KEY NOT NULL,
	`token_hash` text NOT NULL,
	`prefix` text NOT NULL,
	`label` text DEFAULT 'manual enrollment' NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`expires_at` integer NOT NULL,
	`used_at` integer,
	`used_by_machine_id` text,
	`created_by` text,
	`auto_approve` integer DEFAULT true NOT NULL,
	FOREIGN KEY (`used_by_machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `enrollment_tokens_hash_unique` ON `enrollment_tokens` (`token_hash`);--> statement-breakpoint
CREATE INDEX `enrollment_tokens_expiry_idx` ON `enrollment_tokens` (`expires_at`);--> statement-breakpoint
CREATE TABLE `filesystem_samples` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`machine_id` text NOT NULL,
	`snapshot_sequence` integer NOT NULL,
	`observed_at` integer NOT NULL,
	`mount` text NOT NULL,
	`fs_type` text NOT NULL,
	`device` text NOT NULL,
	`total_bytes` integer NOT NULL,
	`used_bytes` integer NOT NULL,
	`available_bytes` integer NOT NULL,
	`read_only` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `filesystem_machine_time_idx` ON `filesystem_samples` (`machine_id`,`observed_at`);--> statement-breakpoint
CREATE TABLE `incident_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`incident_id` text NOT NULL,
	`at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`type` text NOT NULL,
	`message` text NOT NULL,
	`actor` text,
	FOREIGN KEY (`incident_id`) REFERENCES `incidents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `incident_events_incident_idx` ON `incident_events` (`incident_id`,`at`);--> statement-breakpoint
CREATE TABLE `incidents` (
	`id` text PRIMARY KEY NOT NULL,
	`rule_id` text,
	`machine_id` text,
	`monitor_id` text,
	`kind` text NOT NULL,
	`severity` text NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`title` text NOT NULL,
	`message` text NOT NULL,
	`condition_key` text NOT NULL,
	`dedupe_key` text NOT NULL,
	`started_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`acknowledged_at` integer,
	`acknowledged_by` text,
	`resolved_at` integer,
	`last_notified_at` integer,
	`context` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`rule_id`) REFERENCES `alert_rules`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`monitor_id`) REFERENCES `synthetic_monitors`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `incidents_dedupe_unique` ON `incidents` (`dedupe_key`);--> statement-breakpoint
CREATE INDEX `incidents_status_idx` ON `incidents` (`status`,`severity`);--> statement-breakpoint
CREATE INDEX `incidents_machine_idx` ON `incidents` (`machine_id`,`started_at`);--> statement-breakpoint
CREATE TABLE `machine_collectors` (
	`machine_id` text NOT NULL,
	`key` text NOT NULL,
	`available` integer DEFAULT false NOT NULL,
	`detail` text,
	`last_success_at` integer,
	`last_error_at` integer,
	`last_error` text,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	PRIMARY KEY(`machine_id`, `key`),
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `machine_credentials` (
	`id` text PRIMARY KEY NOT NULL,
	`machine_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`prefix` text NOT NULL,
	`label` text DEFAULT 'agent' NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`last_used_at` integer,
	`revoked_at` integer,
	`revoked_reason` text,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `machine_credentials_hash_unique` ON `machine_credentials` (`token_hash`);--> statement-breakpoint
CREATE INDEX `machine_credentials_machine_idx` ON `machine_credentials` (`machine_id`);--> statement-breakpoint
CREATE TABLE `machine_inventory` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`machine_id` text NOT NULL,
	`collected_at` integer NOT NULL,
	`hardware` text NOT NULL,
	`system` text NOT NULL,
	`tailscale` text,
	`received_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `machine_inventory_machine_time_idx` ON `machine_inventory` (`machine_id`,`collected_at`);--> statement-breakpoint
CREATE TABLE `machine_updates` (
	`machine_id` text PRIMARY KEY NOT NULL,
	`pending_count` integer,
	`security_count` integer,
	`reboot_required` integer,
	`detail` text,
	`checked_at` integer NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `machines` (
	`id` text PRIMARY KEY NOT NULL,
	`display_name` text NOT NULL,
	`hostname` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`category` text DEFAULT 'other' NOT NULL,
	`availability_policy` text DEFAULT 'on-demand' NOT NULL,
	`provider` text,
	`tags` text DEFAULT '[]' NOT NULL,
	`notes` text,
	`os` text,
	`os_version` text,
	`kernel` text,
	`architecture` text,
	`agent_version` text,
	`protocol_version` integer,
	`boot_id` text,
	`session_id` text,
	`first_seen_at` integer,
	`last_seen_at` integer,
	`last_heartbeat_at` integer,
	`last_observation_at` integer,
	`last_status_change_at` integer,
	`uptime_seconds` integer,
	`cpu_pct` real,
	`cpu_cores` integer,
	`memory_pct` real,
	`memory_used_bytes` integer,
	`memory_total_bytes` integer,
	`storage_pct` real,
	`storage_used_bytes` integer,
	`storage_total_bytes` integer,
	`net_rx_bps` real,
	`net_tx_bps` real,
	`ip_addresses` text DEFAULT '[]' NOT NULL,
	`tailscale_dns_name` text,
	`monitoring_enabled` integer DEFAULT true NOT NULL,
	`maintenance_until` integer,
	`incidents_muted` integer DEFAULT false NOT NULL,
	`unreachable_after_seconds` integer DEFAULT 20 NOT NULL,
	`offline_after_seconds` integer DEFAULT 60 NOT NULL,
	`incident_grace_seconds` integer DEFAULT 120 NOT NULL,
	`agent_update_available` integer DEFAULT false NOT NULL,
	`simulated` integer DEFAULT false NOT NULL,
	`enrollment_method` text DEFAULT 'manual' NOT NULL,
	`ssh_host` text,
	`ssh_port` integer DEFAULT 22,
	`ssh_username` text,
	`ssh_credential_ref` text,
	`ssh_host_key_fingerprint` text,
	`tailscale_hostname` text,
	`host_key_status` text DEFAULT 'unknown' NOT NULL,
	`created_by` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `machines_status_idx` ON `machines` (`status`);--> statement-breakpoint
CREATE INDEX `machines_provider_idx` ON `machines` (`provider`);--> statement-breakpoint
CREATE INDEX `machines_last_seen_idx` ON `machines` (`last_seen_at`);--> statement-breakpoint
CREATE INDEX `machines_category_idx` ON `machines` (`category`);--> statement-breakpoint
CREATE TABLE `monitor_checks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`monitor_id` text NOT NULL,
	`checked_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`success` integer NOT NULL,
	`latency_ms` real,
	`status_code` integer,
	`error` text,
	`tls_expires_at` integer,
	FOREIGN KEY (`monitor_id`) REFERENCES `synthetic_monitors`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `monitor_checks_monitor_time_idx` ON `monitor_checks` (`monitor_id`,`checked_at`);--> statement-breakpoint
CREATE TABLE `network_interface_samples` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`machine_id` text NOT NULL,
	`snapshot_sequence` integer NOT NULL,
	`observed_at` integer NOT NULL,
	`interface` text NOT NULL,
	`rx_bytes` integer NOT NULL,
	`tx_bytes` integer NOT NULL,
	`rx_packets` integer NOT NULL,
	`tx_packets` integer NOT NULL,
	`rx_errors` integer NOT NULL,
	`tx_errors` integer NOT NULL,
	`rx_dropped` integer NOT NULL,
	`tx_dropped` integer NOT NULL,
	`rx_bps` real,
	`tx_bps` real,
	`classification` text DEFAULT 'unknown' NOT NULL,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `network_sample_machine_time_idx` ON `network_interface_samples` (`machine_id`,`observed_at`);--> statement-breakpoint
CREATE INDEX `network_sample_iface_idx` ON `network_interface_samples` (`machine_id`,`interface`,`observed_at`);--> statement-breakpoint
CREATE TABLE `network_interfaces` (
	`machine_id` text NOT NULL,
	`name` text NOT NULL,
	`classification` text DEFAULT 'unknown' NOT NULL,
	`addresses` text DEFAULT '[]' NOT NULL,
	`speed_mbps` real,
	`link_up` integer,
	`monitored` integer DEFAULT true NOT NULL,
	`accounting` integer DEFAULT false NOT NULL,
	`last_seen_at` integer,
	PRIMARY KEY(`machine_id`, `name`),
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `network_state` (
	`machine_id` text NOT NULL,
	`interface` text NOT NULL,
	`last_rx_bytes` integer NOT NULL,
	`last_tx_bytes` integer NOT NULL,
	`last_rx_packets` integer NOT NULL,
	`last_tx_packets` integer NOT NULL,
	`last_observed_at` integer NOT NULL,
	`last_boot_id` text NOT NULL,
	`last_session_id` text NOT NULL,
	`resets` integer DEFAULT 0 NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	PRIMARY KEY(`machine_id`, `interface`),
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `network_usage_daily` (
	`machine_id` text NOT NULL,
	`interface` text NOT NULL,
	`day_start` integer NOT NULL,
	`rx_bytes` integer DEFAULT 0 NOT NULL,
	`tx_bytes` integer DEFAULT 0 NOT NULL,
	`coverage_ms` integer DEFAULT 0 NOT NULL,
	`incomplete` integer DEFAULT false NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	PRIMARY KEY(`machine_id`, `interface`, `day_start`),
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `network_daily_day_idx` ON `network_usage_daily` (`day_start`);--> statement-breakpoint
CREATE TABLE `network_usage_hourly` (
	`machine_id` text NOT NULL,
	`interface` text NOT NULL,
	`bucket_start` integer NOT NULL,
	`rx_bytes` integer DEFAULT 0 NOT NULL,
	`tx_bytes` integer DEFAULT 0 NOT NULL,
	`rx_packets` integer DEFAULT 0 NOT NULL,
	`tx_packets` integer DEFAULT 0 NOT NULL,
	`coverage_ms` integer DEFAULT 0 NOT NULL,
	`sample_count` integer DEFAULT 0 NOT NULL,
	`incomplete` integer DEFAULT false NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	PRIMARY KEY(`machine_id`, `interface`, `bucket_start`),
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `network_hourly_bucket_idx` ON `network_usage_hourly` (`bucket_start`);--> statement-breakpoint
CREATE TABLE `notification_destinations` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`type` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`config_encrypted` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `notification_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`incident_id` text,
	`destination_id` text NOT NULL,
	`event` text DEFAULT 'incident' NOT NULL,
	`payload` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`last_error` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`sent_at` integer,
	FOREIGN KEY (`incident_id`) REFERENCES `incidents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`destination_id`) REFERENCES `notification_destinations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `notification_jobs_due_idx` ON `notification_jobs` (`status`,`next_attempt_at`);--> statement-breakpoint
CREATE TABLE `notification_logs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`destination_id` text NOT NULL,
	`job_id` text,
	`at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`success` integer NOT NULL,
	`message` text
);
--> statement-breakpoint
CREATE INDEX `notification_logs_destination_idx` ON `notification_logs` (`destination_id`,`at`);--> statement-breakpoint
CREATE TABLE `provider_quota_groups` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`provider` text DEFAULT 'custom' NOT NULL,
	`monthly_outbound_limit_bytes` integer,
	`monthly_inbound_limit_bytes` integer,
	`reset_day` integer DEFAULT 1 NOT NULL,
	`soft_threshold_pct` real DEFAULT 80 NOT NULL,
	`notes` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `provider_quota_members` (
	`group_id` text NOT NULL,
	`machine_id` text NOT NULL,
	PRIMARY KEY(`group_id`, `machine_id`),
	FOREIGN KEY (`group_id`) REFERENCES `provider_quota_groups`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `provisioning_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`machine_id` text,
	`type` text NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`steps` text DEFAULT '[]' NOT NULL,
	`host` text,
	`port` integer,
	`username` text,
	`credential_ref` text,
	`host_key_fingerprint` text,
	`release_id` text,
	`requested_by` text,
	`error` text,
	`output` text,
	`attempt` integer DEFAULT 0 NOT NULL,
	`cancel_requested` integer DEFAULT false NOT NULL,
	`lease_until` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`started_at` integer,
	`finished_at` integer,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`release_id`) REFERENCES `agent_releases`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `provisioning_jobs_status_idx` ON `provisioning_jobs` (`status`,`created_at`);--> statement-breakpoint
CREATE TABLE `schema_meta` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `services` (
	`machine_id` text NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`load_state` text DEFAULT 'loaded' NOT NULL,
	`active_state` text DEFAULT 'unknown' NOT NULL,
	`sub_state` text DEFAULT 'unknown' NOT NULL,
	`unit_file_state` text,
	`failed` integer DEFAULT false NOT NULL,
	`monitored` integer DEFAULT false NOT NULL,
	`ignored` integer DEFAULT false NOT NULL,
	`last_changed_at` integer,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	PRIMARY KEY(`machine_id`, `name`),
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `session` (
	`id` text PRIMARY KEY NOT NULL,
	`expiresAt` integer NOT NULL,
	`token` text NOT NULL,
	`ipAddress` text,
	`userAgent` text,
	`userId` text NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	`impersonatedBy` text,
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `session_token_unique` ON `session` (`token`);--> statement-breakpoint
CREATE INDEX `session_user_idx` ON `session` (`userId`);--> statement-breakpoint
CREATE INDEX `session_expiry_idx` ON `session` (`expiresAt`);--> statement-breakpoint
CREATE TABLE `ssh_host_keys` (
	`host` text NOT NULL,
	`port` integer NOT NULL,
	`key_type` text NOT NULL,
	`fingerprint` text NOT NULL,
	`public_key` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`first_seen_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`approved_at` integer,
	`approved_by` text,
	PRIMARY KEY(`host`, `port`, `key_type`)
);
--> statement-breakpoint
CREATE TABLE `synthetic_monitors` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`type` text NOT NULL,
	`target` text NOT NULL,
	`machine_id` text,
	`interval_seconds` integer DEFAULT 60 NOT NULL,
	`timeout_ms` integer DEFAULT 10000 NOT NULL,
	`expected_status` integer,
	`failure_threshold` integer DEFAULT 3 NOT NULL,
	`recovery_threshold` integer DEFAULT 2 NOT NULL,
	`maintenance` integer DEFAULT false NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`authorized_private` integer DEFAULT false NOT NULL,
	`status` text DEFAULT 'unknown' NOT NULL,
	`last_checked_at` integer,
	`last_latency_ms` real,
	`last_error` text,
	`tls_expires_at` integer,
	`consecutive_failures` integer DEFAULT 0 NOT NULL,
	`consecutive_successes` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `monitors_due_idx` ON `synthetic_monitors` (`enabled`,`last_checked_at`);--> statement-breakpoint
CREATE TABLE `telemetry_rollups` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`machine_id` text NOT NULL,
	`resolution` text NOT NULL,
	`bucket_start` integer NOT NULL,
	`sample_count` integer NOT NULL,
	`coverage_ms` integer NOT NULL,
	`cpu_avg` real,
	`cpu_min` real,
	`cpu_max` real,
	`cpu_last` real,
	`memory_avg` real,
	`memory_min` real,
	`memory_max` real,
	`memory_last` real,
	`storage_avg` real,
	`storage_max` real,
	`net_rx_avg` real,
	`net_rx_max` real,
	`net_tx_avg` real,
	`net_tx_max` real,
	`disk_read_avg` real,
	`disk_write_avg` real,
	`temperature_avg` real,
	`temperature_max` real,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `rollups_machine_res_bucket_unique` ON `telemetry_rollups` (`machine_id`,`resolution`,`bucket_start`);--> statement-breakpoint
CREATE INDEX `rollups_bucket_idx` ON `telemetry_rollups` (`resolution`,`bucket_start`);--> statement-breakpoint
CREATE TABLE `telemetry_snapshots` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`machine_id` text NOT NULL,
	`session_id` text NOT NULL,
	`boot_id` text NOT NULL,
	`sequence` integer NOT NULL,
	`observed_at` integer NOT NULL,
	`received_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`cpu_pct` real NOT NULL,
	`cpu_user_pct` real NOT NULL,
	`cpu_system_pct` real NOT NULL,
	`cpu_iowait_pct` real NOT NULL,
	`cpu_steal_pct` real NOT NULL,
	`per_core` text DEFAULT '[]' NOT NULL,
	`load1` real,
	`load5` real,
	`load15` real,
	`memory_total_bytes` integer NOT NULL,
	`memory_used_bytes` integer NOT NULL,
	`memory_available_bytes` integer NOT NULL,
	`memory_cached_bytes` integer,
	`swap_total_bytes` integer NOT NULL,
	`swap_used_bytes` integer NOT NULL,
	`storage_pct` real,
	`storage_used_bytes` integer,
	`storage_total_bytes` integer,
	`temperature_max_c` real,
	`uptime_seconds` integer NOT NULL,
	`process_count` integer,
	`gpu` text,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `telemetry_session_seq_unique` ON `telemetry_snapshots` (`machine_id`,`session_id`,`sequence`);--> statement-breakpoint
CREATE INDEX `telemetry_machine_time_idx` ON `telemetry_snapshots` (`machine_id`,`observed_at`);--> statement-breakpoint
CREATE INDEX `telemetry_received_idx` ON `telemetry_snapshots` (`received_at`);--> statement-breakpoint
CREATE TABLE `twoFactor` (
	`id` text PRIMARY KEY NOT NULL,
	`secret` text NOT NULL,
	`backupCodes` text NOT NULL,
	`userId` text NOT NULL,
	`verified` integer DEFAULT true,
	`failedVerificationCount` integer DEFAULT 0,
	`lockedUntil` integer,
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `two_factor_user_idx` ON `twoFactor` (`userId`);--> statement-breakpoint
CREATE INDEX `two_factor_secret_idx` ON `twoFactor` (`secret`);--> statement-breakpoint
CREATE TABLE `user` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`emailVerified` integer DEFAULT false NOT NULL,
	`image` text,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	`twoFactorEnabled` integer DEFAULT false,
	`role` text DEFAULT 'viewer',
	`banned` integer DEFAULT false,
	`banReason` text,
	`banExpires` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_email_unique` ON `user` (`email`);--> statement-breakpoint
CREATE TABLE `verification` (
	`id` text PRIMARY KEY NOT NULL,
	`identifier` text NOT NULL,
	`value` text NOT NULL,
	`expiresAt` integer NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `verification_identifier_idx` ON `verification` (`identifier`);