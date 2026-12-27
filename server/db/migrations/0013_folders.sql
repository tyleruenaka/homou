DROP INDEX `opps_stage`;--> statement-breakpoint
CREATE INDEX `opps_stage` ON `opportunities` (`stage_id`,`position`);--> statement-breakpoint
ALTER TABLE `custom_fields` ADD `folder` text;--> statement-breakpoint
ALTER TABLE `workflows` ADD `folder` text;--> statement-breakpoint
CREATE INDEX `activities_company` ON `activities` (`company_id`,`created_at`) WHERE "activities"."company_id" is not null;--> statement-breakpoint
CREATE INDEX `ai_runs_spent` ON `ai_runs` (`created_at`,`model`,`cost_usd`);--> statement-breakpoint
UPDATE `workflows` SET `paused_reason` = replace(`paused_reason`, 'Too many emails came back', 'Too many emails bounced') WHERE `paused_reason` LIKE 'Too many emails came back%';--> statement-breakpoint
UPDATE `mailboxes` SET `paused_reason` = replace(`paused_reason`, 'emails came back', 'emails bounced') WHERE `paused_reason` LIKE '%emails came back%';--> statement-breakpoint
UPDATE `messages` SET `error` = replace(`error`, 'This email came back.', 'This email bounced.') WHERE `error` LIKE 'This email came back.%';--> statement-breakpoint
UPDATE `workflow_runs` SET `reason` = 'The email bounced' WHERE `reason` = 'The email came back';--> statement-breakpoint
INSERT OR IGNORE INTO `settings` (`key`, `value`, `secret`, `updated_at`) SELECT s.`key` || ':' || j.`key`, j.`value`, 0, s.`updated_at` FROM `settings` s, json_each(s.`value`) j WHERE s.`key` IN ('held_moves', 'held_appointments');--> statement-breakpoint
DELETE FROM `settings` WHERE `key` IN ('held_moves', 'held_appointments');
