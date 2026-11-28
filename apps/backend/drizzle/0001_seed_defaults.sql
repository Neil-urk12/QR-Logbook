INSERT OR IGNORE INTO `destinations` (`name`, `is_active`) VALUES
  ('Registrar', 1),
  ('Cashier', 1),
  ('Admissions', 1),
  ('Guidance Office', 1),
  ('Principal''s Office', 1),
  ('Accounting', 1),
  ('Library', 1),
  ('Clinic', 1),
  ('Other', 1);
--> statement-breakpoint
INSERT OR IGNORE INTO `settings` (`key`, `value`) VALUES
  ('closing_time', '17:00');
