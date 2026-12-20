CREATE TABLE IF NOT EXISTS minigame_maps (
  map_id CHAR(36) NOT NULL PRIMARY KEY,
  owner_fpixel_uuid CHAR(36) NOT NULL,
  name VARCHAR(64) NOT NULL,
  gamemode VARCHAR(32) NOT NULL,
  min_players INT NOT NULL DEFAULT 2,
  max_players INT NOT NULL DEFAULT 8,
  status ENUM('draft', 'in_review', 'approved', 'rejected') NOT NULL DEFAULT 'draft',
  markers_json LONGTEXT NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_minigame_maps_owner_mode (owner_fpixel_uuid, gamemode),
  CONSTRAINT chk_minigame_maps_markers_json CHECK (JSON_VALID(markers_json)),
  CONSTRAINT fk_minigame_maps_owner
    FOREIGN KEY (owner_fpixel_uuid) REFERENCES fpixel_accounts (fpixel_uuid)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
