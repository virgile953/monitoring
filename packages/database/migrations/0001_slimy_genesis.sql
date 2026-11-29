ALTER TABLE `enrollment_tokens` ADD `machine_id` text REFERENCES machines(id);--> statement-breakpoint
ALTER TABLE `enrollment_tokens` ADD `kind` text DEFAULT 'enroll' NOT NULL;