CREATE TABLE `stock_operations` (
	`user_id` text NOT NULL,
	`operation_id` text NOT NULL,
	`site_id` text NOT NULL,
	`request_json` text NOT NULL,
	`before_json` text NOT NULL,
	`after_json` text NOT NULL,
	`undo_of` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT `stock_operations_pk` PRIMARY KEY(`user_id`, `operation_id`)
);
--> statement-breakpoint
ALTER TABLE `bottle_captures` ADD `delivery_id` text;--> statement-breakpoint
ALTER TABLE `bottle_captures` ADD `acquired_at` text;--> statement-breakpoint
ALTER TABLE `bottle_captures` ADD `supplier` text;--> statement-breakpoint
ALTER TABLE `bottles` ADD `supplier` text;--> statement-breakpoint
ALTER TABLE `bottles` ADD `delivery_id` text;--> statement-breakpoint
ALTER TABLE `bottles` ADD `reserved_for` text;--> statement-breakpoint
ALTER TABLE `bottles` ADD `needs_put_away` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `bottles` ADD `stock_revision` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `stock_operations_undo_idx` ON `stock_operations` (`user_id`,`undo_of`);--> statement-breakpoint
CREATE INDEX `stock_operations_site_created_idx` ON `stock_operations` (`site_id`,`created_at`);