CREATE TABLE `process_samples` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`machine_id` text NOT NULL,
	`observed_at` integer NOT NULL,
	`pid` integer NOT NULL,
	`started_at` integer NOT NULL,
	`name` text NOT NULL,
	`command` text NOT NULL,
	`state` text NOT NULL,
	`threads` integer NOT NULL,
	`cpu_pct` real,
	`cpu_lazy_pct` real,
	`memory_bytes` integer NOT NULL,
	`memory_pct` real NOT NULL,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `process_sample_unique` ON `process_samples` (`machine_id`,`pid`,`started_at`,`observed_at`);--> statement-breakpoint
CREATE INDEX `process_sample_machine_time_idx` ON `process_samples` (`machine_id`,`observed_at`);--> statement-breakpoint
CREATE INDEX `process_sample_process_time_idx` ON `process_samples` (`machine_id`,`pid`,`started_at`,`observed_at`);--> statement-breakpoint
CREATE TABLE `process_states` (
	`machine_id` text PRIMARY KEY NOT NULL,
	`observed_at` integer NOT NULL,
	`received_at` integer NOT NULL,
	`total_process_count` integer NOT NULL,
	`processes` text DEFAULT '[]' NOT NULL,
	`last_history_at` integer,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade
);
