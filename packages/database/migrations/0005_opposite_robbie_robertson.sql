CREATE INDEX `disk_io_machine_sequence_idx` ON `disk_io_samples` (`machine_id`,`snapshot_sequence`);--> statement-breakpoint
CREATE INDEX `filesystem_machine_sequence_idx` ON `filesystem_samples` (`machine_id`,`snapshot_sequence`);--> statement-breakpoint
CREATE INDEX `network_sample_machine_sequence_idx` ON `network_interface_samples` (`machine_id`,`snapshot_sequence`);