CREATE TABLE `chat_subagent_links` (
	`child_session_id` text PRIMARY KEY NOT NULL,
	`parent_session_id` text NOT NULL,
	`parent_item_id` text NOT NULL,
	`parent_turn_id` text NOT NULL,
	`scope_id` text NOT NULL,
	`agent` text NOT NULL,
	`title` text NOT NULL,
	`status` text NOT NULL,
	`depth` integer NOT NULL,
	`command_id` text,
	`last_notified_turn_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `chat_subagent_links_parent_id_idx` ON `chat_subagent_links` (`parent_session_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `chat_subagent_links_command_id_idx` ON `chat_subagent_links` (`command_id`);