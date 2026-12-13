ALTER TABLE `speed_tests` ADD `provider` text DEFAULT 'custom' NOT NULL;--> statement-breakpoint
ALTER TABLE `speed_tests` ADD `target_host` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `speed_tests` ADD `target_port` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `speed_tests` ADD `duration_seconds` integer DEFAULT 10 NOT NULL;--> statement-breakpoint
ALTER TABLE `speed_tests` ADD `mode` text DEFAULT 'iperf3' NOT NULL;--> statement-breakpoint
UPDATE `speed_tests` SET
	`mode` = 'http',
	`provider` = CASE WHEN `target_kind` = 'monitoring-server' THEN 'monitoring-server' ELSE 'custom' END;