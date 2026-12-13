CREATE TABLE `chat_subagent_commands` (
	`command_id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`digest` text NOT NULL,
	`scope_id` text NOT NULL,
	`parent_session_id` text,
	`child_session_id` text,
	`parent_item_id` text,
	`parent_turn_id` text,
	`title` text,
	`depth` integer,
	`status` text NOT NULL,
	`result_json` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `chat_subagent_commands_parent_id_idx` ON `chat_subagent_commands` (`parent_session_id`);