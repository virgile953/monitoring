CREATE TABLE `speedtest_machine_defaults` (
	`machine_id` text PRIMARY KEY NOT NULL,
	`overrides` text DEFAULT '{}' NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_by` text,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `speedtest_servers` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`provider` text DEFAULT 'external-iperf3' NOT NULL,
	`host` text NOT NULL,
	`port_expression` text NOT NULL,
	`transports` text DEFAULT '["tcp"]' NOT NULL,
	`country` text DEFAULT '' NOT NULL,
	`city` text,
	`region` text,
	`capacity_mbps` integer,
	`ip_versions` text DEFAULT '["4"]' NOT NULL,
	`directions` text DEFAULT '["download","upload"]' NOT NULL,
	`max_duration_seconds` integer,
	`max_streams` integer,
	`max_bitrate_mbps` integer,
	`priority` integer DEFAULT 100 NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`classification` text DEFAULT 'public' NOT NULL,
	`documentation_url` text,
	`notes` text,
	`builtin` integer DEFAULT false NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `speedtest_servers_priority_idx` ON `speedtest_servers` (`priority`,`name`);--> statement-breakpoint
ALTER TABLE `speed_tests` ADD `server_id` text;--> statement-breakpoint
ALTER TABLE `speed_tests` ADD `server_name` text;--> statement-breakpoint
ALTER TABLE `speed_tests` ADD `resolved_ip` text;--> statement-breakpoint
ALTER TABLE `speed_tests` ADD `download_port` integer;--> statement-breakpoint
ALTER TABLE `speed_tests` ADD `upload_port` integer;--> statement-breakpoint
ALTER TABLE `speed_tests` ADD `transport` text DEFAULT 'tcp' NOT NULL;--> statement-breakpoint
ALTER TABLE `speed_tests` ADD `download_duration_seconds` integer;--> statement-breakpoint
ALTER TABLE `speed_tests` ADD `upload_duration_seconds` integer;--> statement-breakpoint
ALTER TABLE `speed_tests` ADD `requested_streams` integer;--> statement-breakpoint
ALTER TABLE `speed_tests` ADD `effective_streams` integer;--> statement-breakpoint
ALTER TABLE `speed_tests` ADD `actual_download_duration_ms` integer;--> statement-breakpoint
ALTER TABLE `speed_tests` ADD `actual_upload_duration_ms` integer;--> statement-breakpoint
ALTER TABLE `speed_tests` ADD `port_strategy` text;--> statement-breakpoint
ALTER TABLE `speed_tests` ADD `estimated_traffic_bytes` integer;--> statement-breakpoint
ALTER TABLE `speed_tests` ADD `selection_ms` integer;--> statement-breakpoint
ALTER TABLE `speed_tests` ADD `error_code` text;--> statement-breakpoint
ALTER TABLE `speed_tests` ADD `connection_attempts` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `speed_tests` ADD `server_fallbacks` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `speed_tests` ADD `config_snapshot` text;--> statement-breakpoint
CREATE INDEX `speed_tests_server_time_idx` ON `speed_tests` (`server_id`,`created_at`);