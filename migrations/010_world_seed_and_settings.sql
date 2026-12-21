ALTER TABLE cloud_worlds
  ADD COLUMN IF NOT EXISTS world_seed VARCHAR(128) NULL AFTER world_kind,
  ADD COLUMN IF NOT EXISTS settings_json JSON NULL AFTER members_json;
