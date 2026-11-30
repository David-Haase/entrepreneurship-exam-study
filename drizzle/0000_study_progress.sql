CREATE TABLE `study_progress` (
  `profile_hash` text NOT NULL,
  `bank_id` text NOT NULL,
  `revision` integer NOT NULL,
  `records` text NOT NULL,
  PRIMARY KEY (`profile_hash`, `bank_id`)
);
