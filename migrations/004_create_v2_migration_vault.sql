CREATE TABLE IF NOT EXISTS player_profiles_v3 (
  fpixel_uuid CHAR(36) NOT NULL PRIMARY KEY,
  rank_id VARCHAR(32) NOT NULL DEFAULT 'MEMBER',
  rank_weight INT NOT NULL DEFAULT 10,
  coins BIGINT NOT NULL DEFAULT 0,
  level INT NOT NULL DEFAULT 0,
  experience DOUBLE NOT NULL DEFAULT 0,
  stats_json LONGTEXT NOT NULL,
  source_checksum CHAR(64) NOT NULL,
  migrated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_player_profiles_v3_rank (rank_weight DESC),
  CONSTRAINT chk_player_profiles_v3_stats_json CHECK (JSON_VALID(stats_json)),
  CONSTRAINT fk_player_profiles_v3_account
    FOREIGN KEY (fpixel_uuid) REFERENCES fpixel_accounts (fpixel_uuid)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS player_inventories_v3 (
  fpixel_uuid CHAR(36) NOT NULL PRIMARY KEY,
  source_legacy_uuid VARCHAR(64) NOT NULL,
  source_client_type ENUM('java', 'bedrock') NOT NULL,
  data_version INT NOT NULL DEFAULT 5023,
  inventory_json LONGTEXT NOT NULL,
  armor_json LONGTEXT NOT NULL,
  offhand_json LONGTEXT NULL,
  ender_chest_json LONGTEXT NOT NULL,
  xp_level INT NOT NULL DEFAULT 0,
  xp_progress FLOAT NOT NULL DEFAULT 0,
  health DOUBLE NOT NULL DEFAULT 20,
  food_level INT NOT NULL DEFAULT 20,
  source_checksum CHAR(64) NOT NULL,
  migrated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT chk_player_inventories_v3_inv CHECK (JSON_VALID(inventory_json)),
  CONSTRAINT chk_player_inventories_v3_armor CHECK (JSON_VALID(armor_json)),
  CONSTRAINT chk_player_inventories_v3_offhand CHECK (offhand_json IS NULL OR JSON_VALID(offhand_json)),
  CONSTRAINT chk_player_inventories_v3_ender CHECK (JSON_VALID(ender_chest_json)),
  CONSTRAINT fk_player_inventories_v3_account
    FOREIGN KEY (fpixel_uuid) REFERENCES fpixel_accounts (fpixel_uuid)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS migration_vault_items (
  id CHAR(36) NOT NULL PRIMARY KEY,
  fpixel_uuid CHAR(36) NOT NULL,
  idempotency_key CHAR(64) NOT NULL,
  source_client_type ENUM('java', 'bedrock') NOT NULL,
  source_legacy_uuid VARCHAR(64) NOT NULL,
  container_type ENUM('survival_inventory', 'ender_chest', 'player_world') NOT NULL,
  data_version INT NOT NULL DEFAULT 5023,
  items_json LONGTEXT NOT NULL,
  claimed_at TIMESTAMP(3) NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_migration_vault_idempotency (idempotency_key),
  KEY idx_migration_vault_fpixel_unclaimed (fpixel_uuid, claimed_at),
  CONSTRAINT chk_migration_vault_items_json CHECK (JSON_VALID(items_json)),
  CONSTRAINT fk_migration_vault_items_account
    FOREIGN KEY (fpixel_uuid) REFERENCES fpixel_accounts (fpixel_uuid)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
