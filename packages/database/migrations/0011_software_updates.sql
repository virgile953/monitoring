CREATE TABLE `software_update_settings` (
	`id` text PRIMARY KEY NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`offline` integer DEFAULT false NOT NULL,
	`active_source` text DEFAULT 'local' NOT NULL,
	`source_url` text,
	`source_name` text DEFAULT 'Local operator artifacts' NOT NULL,
	`server_channel` text DEFAULT 'stable' NOT NULL,
	`agent_channel` text DEFAULT 'stable' NOT NULL,
	`automatic_checks` integer DEFAULT false NOT NULL,
	`check_interval_minutes` integer DEFAULT 360 NOT NULL,
	`automatic_download` integer DEFAULT false NOT NULL,
	`cache_retention` integer DEFAULT 3 NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`last_attempt_at` integer,
	`last_success_at` integer,
	`last_error` text,
	`next_check_at` integer,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `release_catalog_cache` (
	`source_id` text PRIMARY KEY NOT NULL,
	`etag` text,
	`last_modified` text,
	`catalog_json` text NOT NULL,
	`fetched_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `release_catalog_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`source_id` text NOT NULL,
	`component` text NOT NULL,
	`version` text NOT NULL,
	`channel` text NOT NULL,
	`release_id` text NOT NULL,
	`published_at` integer NOT NULL,
	`source_revision` text,
	`notes` text,
	`minimum_server_version` text,
	`protocol_min` integer,
	`protocol_max` integer,
	`database_migration` text,
	`upgrade_notes` text,
	`rollback_notes` text,
	`catalog_json` text NOT NULL,
	`verified_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `release_catalog_entry_identity` ON `release_catalog_entries` (`source_id`,`component`,`version`);
--> statement-breakpoint
CREATE INDEX `release_catalog_entry_component_idx` ON `release_catalog_entries` (`component`,`channel`);
--> statement-breakpoint
CREATE TABLE `artifact_downloads` (
	`id` text PRIMARY KEY NOT NULL,
	`source_id` text NOT NULL,
	`component` text NOT NULL,
	`version` text NOT NULL,
	`channel` text NOT NULL,
	`release_id` text NOT NULL,
	`platform` text NOT NULL,
	`architecture` text NOT NULL,
	`artifact_name` text NOT NULL,
	`checksum` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`url` text,
	`status` text NOT NULL,
	`cache_path` text,
	`bytes_downloaded` integer DEFAULT 0 NOT NULL,
	`error` text,
	`attempts` integer DEFAULT 0 NOT NULL,
	`pinned` integer DEFAULT false NOT NULL,
	`operator_supplied` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`completed_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `artifact_download_identity` ON `artifact_downloads` (`component`,`version`,`platform`,`architecture`,`checksum`);
--> statement-breakpoint
CREATE INDEX `artifact_download_status_idx` ON `artifact_downloads` (`status`);
