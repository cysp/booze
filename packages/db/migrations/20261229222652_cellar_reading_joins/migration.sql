CREATE TABLE `cellar_reading_joins` (
	`site_id` text NOT NULL,
	`request_fingerprint` text NOT NULL,
	`reading_id` text NOT NULL,
	`predecessor` text,
	CONSTRAINT `cellar_reading_joins_pk` PRIMARY KEY(`site_id`, `request_fingerprint`),
	CONSTRAINT `fk_cellar_reading_joins_site_id_reading_id_cellar_evidence_site_id_id_fk` FOREIGN KEY (`site_id`,`reading_id`) REFERENCES `cellar_evidence`(`site_id`,`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `cellar_reading_joins_by_reading` ON `cellar_reading_joins` (`site_id`,`reading_id`);