CREATE TABLE `cellar_annotation_targets` (
	`site_id` text NOT NULL,
	`annotation_id` text NOT NULL,
	`ordinal` integer NOT NULL,
	`bottle_id` text,
	`beverage_id` text,
	`location_id` text,
	CONSTRAINT `cellar_annotation_targets_pk` PRIMARY KEY(`site_id`, `annotation_id`, `ordinal`),
	CONSTRAINT `fk_cellar_annotation_targets_site_id_annotation_id_cellar_annotations_site_id_id_fk` FOREIGN KEY (`site_id`,`annotation_id`) REFERENCES `cellar_annotations`(`site_id`,`id`),
	CONSTRAINT `fk_cellar_annotation_targets_site_id_bottle_id_cellar_bottles_site_id_id_fk` FOREIGN KEY (`site_id`,`bottle_id`) REFERENCES `cellar_bottles`(`site_id`,`id`),
	CONSTRAINT `fk_cellar_annotation_targets_site_id_beverage_id_cellar_beverages_site_id_id_fk` FOREIGN KEY (`site_id`,`beverage_id`) REFERENCES `cellar_beverages`(`site_id`,`id`),
	CONSTRAINT `fk_cellar_annotation_targets_site_id_location_id_cellar_locations_site_id_id_fk` FOREIGN KEY (`site_id`,`location_id`) REFERENCES `cellar_locations`(`site_id`,`id`),
	CONSTRAINT "annotation_target" CHECK((bottle_id is not null) + (beverage_id is not null) + (location_id is not null) = 1)
);
--> statement-breakpoint
CREATE TABLE `cellar_annotations` (
	`site_id` text NOT NULL,
	`id` text NOT NULL,
	`kind` text NOT NULL,
	`author` text NOT NULL,
	`body_json` text NOT NULL,
	`evidence_id` text,
	`recorded_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`withdrawn_at` text,
	CONSTRAINT `cellar_annotations_pk` PRIMARY KEY(`site_id`, `id`),
	CONSTRAINT `fk_cellar_annotations_site_id_sites_id_fk` FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`),
	CONSTRAINT `fk_cellar_annotations_site_id_evidence_id_cellar_evidence_site_id_id_fk` FOREIGN KEY (`site_id`,`evidence_id`) REFERENCES `cellar_evidence`(`site_id`,`id`),
	CONSTRAINT "annotation_kind" CHECK(kind in ('assessment','observation','note')),
	CONSTRAINT "annotation_body" CHECK(json_type(body_json) = 'object')
);
--> statement-breakpoint
CREATE TABLE `cellar_beverages` (
	`site_id` text NOT NULL,
	`id` text NOT NULL,
	`name` text NOT NULL,
	`details_json` text,
	CONSTRAINT `cellar_beverages_pk` PRIMARY KEY(`site_id`, `id`),
	CONSTRAINT `fk_cellar_beverages_site_id_sites_id_fk` FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`),
	CONSTRAINT "beverage_details" CHECK(details_json is null or json_type(details_json) = 'object')
);
--> statement-breakpoint
CREATE TABLE `cellar_bottles` (
	`site_id` text NOT NULL,
	`id` text NOT NULL,
	`beverage_id` text,
	`location_id` text,
	`position` text,
	`bottle_number` text,
	`volume_ml` real,
	`reserved_for` text,
	`status` text DEFAULT 'inStock' NOT NULL,
	`details_json` text,
	`purchase_json` text,
	CONSTRAINT `cellar_bottles_pk` PRIMARY KEY(`site_id`, `id`),
	CONSTRAINT `fk_cellar_bottles_site_id_sites_id_fk` FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`),
	CONSTRAINT `fk_cellar_bottles_site_id_beverage_id_cellar_beverages_site_id_id_fk` FOREIGN KEY (`site_id`,`beverage_id`) REFERENCES `cellar_beverages`(`site_id`,`id`),
	CONSTRAINT `fk_cellar_bottles_site_id_location_id_cellar_locations_site_id_id_fk` FOREIGN KEY (`site_id`,`location_id`) REFERENCES `cellar_locations`(`site_id`,`id`),
	CONSTRAINT "bottle_volume" CHECK(volume_ml is null or (typeof(volume_ml) = 'real' and volume_ml > 0)),
	CONSTRAINT "bottle_status" CHECK(status in ('inStock','consumed','removed','void')),
	CONSTRAINT "bottle_placement" CHECK(status = 'inStock' or (location_id is null and position is null and reserved_for is null))
);
--> statement-breakpoint
CREATE TABLE `cellar_evidence` (
	`site_id` text NOT NULL,
	`id` text NOT NULL,
	`source` text NOT NULL,
	`recorded_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`withdrawn_at` text,
	`capture_id` text,
	`request_fingerprint` text,
	`ordinal` integer,
	`sequence` integer,
	`details_json` text,
	`upload_id` text,
	`ready_at` text,
	CONSTRAINT `cellar_evidence_pk` PRIMARY KEY(`site_id`, `id`),
	CONSTRAINT `fk_cellar_evidence_site_id_sites_id_fk` FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`)
);
--> statement-breakpoint
CREATE TABLE `cellar_locations` (
	`site_id` text NOT NULL,
	`id` text NOT NULL,
	`name` text NOT NULL,
	CONSTRAINT `cellar_locations_pk` PRIMARY KEY(`site_id`, `id`),
	CONSTRAINT `fk_cellar_locations_site_id_sites_id_fk` FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`)
);
--> statement-breakpoint
CREATE TABLE `cellar_operations` (
	`site_id` text NOT NULL,
	`id` text NOT NULL,
	`user_id` text NOT NULL,
	`client` text NOT NULL,
	`request_fingerprint` text NOT NULL,
	`input_fingerprint` text NOT NULL,
	`base_revision` integer NOT NULL,
	`revision` integer,
	`effects_json` text,
	`recorded_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`capture_id` text,
	CONSTRAINT `cellar_operations_pk` PRIMARY KEY(`site_id`, `id`),
	CONSTRAINT `fk_cellar_operations_site_id_sites_id_fk` FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`),
	CONSTRAINT `fk_cellar_operations_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`),
	CONSTRAINT "operation_revision" CHECK(typeof(base_revision) = 'integer' and base_revision >= 0 and (
    (revision is null and effects_json is null) or
    (revision is not null and revision = base_revision + 1 and effects_json is not null
      and json_type(effects_json) = 'array' and json_array_length(effects_json) > 0)))
);
--> statement-breakpoint
CREATE INDEX `annotation_bottle` ON `cellar_annotation_targets` (`site_id`,`bottle_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `cellar_evidence_retry` ON `cellar_evidence` (`site_id`,`request_fingerprint`,`ordinal`);--> statement-breakpoint
CREATE INDEX `cellar_capture_evidence` ON `cellar_evidence` (`site_id`,`capture_id`,`sequence`);--> statement-breakpoint
CREATE UNIQUE INDEX `cellar_capture_claim` ON `cellar_operations` (`site_id`,`capture_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `cellar_write_retry` ON `cellar_operations` (`site_id`,`user_id`,`request_fingerprint`);--> statement-breakpoint
CREATE UNIQUE INDEX `cellar_revision` ON `cellar_operations` (`site_id`,`revision`);