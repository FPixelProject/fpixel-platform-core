CREATE TABLE IF NOT EXISTS player_skins (
  fpixel_uuid CHAR(36) NOT NULL PRIMARY KEY,
  skin_model ENUM('classic', 'slim') NOT NULL DEFAULT 'classic',
  skin_sha256 CHAR(64) NOT NULL,
  skin_png_base64 MEDIUMTEXT NOT NULL,
  cape_sha256 CHAR(64) NULL,
  cape_png_base64 MEDIUMTEXT NULL,
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_player_skins_skin_sha256 (skin_sha256),
  KEY idx_player_skins_cape_sha256 (cape_sha256),
  CONSTRAINT fk_player_skins_account
    FOREIGN KEY (fpixel_uuid) REFERENCES fpixel_accounts (fpixel_uuid)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
