ALTER TABLE minigame_maps
  ADD COLUMN IF NOT EXISTS build_world_id CHAR(36) NULL AFTER owner_fpixel_uuid,
  ADD COLUMN IF NOT EXISTS stage ENUM('building', 'submitted', 'live') NOT NULL DEFAULT 'building' AFTER status,
  ADD COLUMN IF NOT EXISTS live_version INT NOT NULL DEFAULT 0 AFTER stage,
  ADD COLUMN IF NOT EXISTS live_package_sha256 VARCHAR(64) NULL AFTER live_version,
  ADD COLUMN IF NOT EXISTS live_package_path VARCHAR(255) NULL AFTER live_package_sha256,
  ADD COLUMN IF NOT EXISTS secondary_map_id CHAR(36) NULL AFTER live_package_path,
  ADD COLUMN IF NOT EXISTS secondary_status ENUM('in_review', 'rejected') NULL AFTER secondary_map_id,
  ADD COLUMN IF NOT EXISTS secondary_package_sha256 VARCHAR(64) NULL AFTER secondary_status,
  ADD COLUMN IF NOT EXISTS secondary_package_path VARCHAR(255) NULL AFTER secondary_package_sha256;

UPDATE minigame_maps
   SET stage = 'live', live_version = GREATEST(live_version, 1)
 WHERE status = 'approved' AND stage = 'building';

UPDATE minigame_maps
   SET stage = 'submitted'
 WHERE status = 'in_review' AND stage = 'building';
