CREATE TABLE `speed_tests` (
	`id` text PRIMARY KEY NOT NULL,
	`machine_id` text NOT NULL,
	`command_id` text,
	`status` text DEFAULT 'queued' NOT NULL,
	`phase` text DEFAULT 'queued' NOT NULL,
	`target` text NOT NULL,
	`target_kind` text DEFAULT 'monitoring-server' NOT NULL,
	`requested_by` text,
	`latency_ms` real,
	`jitter_ms` real,
	`download_mbps` real,
	`upload_mbps` real,
	`bytes_transferred` integer DEFAULT 0 NOT NULL,
	`error` text,
	`samples` text DEFAULT '[]' NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`started_at` integer,
	`finished_at` integer,
	`expires_at` integer NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `speed_tests_machine_time_idx` ON `speed_tests` (`machine_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `speed_tests_active_idx` ON `speed_tests` (`status`,`expires_at`);--> statement-breakpoint
ALTER TABLE `machines` ADD `capabilities` text DEFAULT '[]' NOT NULL;