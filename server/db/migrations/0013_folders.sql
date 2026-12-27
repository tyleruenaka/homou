ALTER TABLE `custom_fields` ADD `folder` text;--> statement-breakpoint
ALTER TABLE `workflows` ADD `folder` text;--> statement-breakpoint
UPDATE `workflows` SET `paused_reason` = replace(`paused_reason`, 'Too many emails came back', 'Too many emails bounced') WHERE `paused_reason` LIKE 'Too many emails came back%';--> statement-breakpoint
UPDATE `mailboxes` SET `paused_reason` = replace(`paused_reason`, 'emails came back', 'emails bounced') WHERE `paused_reason` LIKE '%emails came back%';--> statement-breakpoint
UPDATE `messages` SET `error` = replace(`error`, 'This email came back.', 'This email bounced.') WHERE `error` LIKE 'This email came back.%';--> statement-breakpoint
UPDATE `workflow_runs` SET `reason` = 'The email bounced' WHERE `reason` = 'The email came back';
