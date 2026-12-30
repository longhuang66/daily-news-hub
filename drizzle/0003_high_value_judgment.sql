ALTER TABLE articles ADD COLUMN hv_score INTEGER NOT NULL DEFAULT -1;
--> statement-breakpoint
ALTER TABLE articles ADD COLUMN hv_level TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE articles ADD COLUMN hv_horizon TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE articles ADD COLUMN hv_domain TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE articles ADD COLUMN hv_types TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE articles ADD COLUMN hv_signals TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE articles ADD COLUMN hv_reason TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE articles ADD COLUMN hv_action TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE articles ADD COLUMN hv_window TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE articles ADD COLUMN opp_score INTEGER NOT NULL DEFAULT -1;
--> statement-breakpoint
ALTER TABLE articles ADD COLUMN opp_action TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE articles ADD COLUMN opp_window TEXT NOT NULL DEFAULT '';
