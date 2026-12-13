CREATE TABLE `chat_operations` (
	`operation_id` text PRIMARY KEY NOT NULL,
	`dedupe_key` text NOT NULL,
	`kind` text NOT NULL,
	`session_id` text,
	`scope_id` text,
	`client_id` text,
	`item_id` text,
	`payload_json` text NOT NULL,
	`payload_digest` text NOT NULL,
	`state` text NOT NULL,
	`result_json` text,
	`blocked_reason` text,
	`retry_of_operation_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `chat_operations_dedupe_key_unique` ON `chat_operations` (`dedupe_key`);--> statement-breakpoint
CREATE INDEX `chat_operations_session_id_idx` ON `chat_operations` (`session_id`);--> statement-breakpoint
CREATE INDEX `chat_operations_state_idx` ON `chat_operations` (`state`);--> statement-breakpoint
CREATE TABLE `chat_takeover_leases` (
	`lease_key` text PRIMARY KEY NOT NULL,
	`attempt_id` text NOT NULL,
	`owner_session_id` text NOT NULL,
	`predecessor_session_id` text,
	`agent_config_id` text,
	`state` text NOT NULL,
	`fence` integer DEFAULT 1 NOT NULL,
	`blocked_reason` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
