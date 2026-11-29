ALTER TABLE `synthetic_monitors` ADD `expected_result` text;--> statement-breakpoint
ALTER TABLE `telemetry_snapshots` ADD `net_rx_bps` real;--> statement-breakpoint
ALTER TABLE `telemetry_snapshots` ADD `net_tx_bps` real;--> statement-breakpoint
ALTER TABLE `telemetry_snapshots` ADD `disk_read_bps` real;--> statement-breakpoint
ALTER TABLE `telemetry_snapshots` ADD `disk_write_bps` real;