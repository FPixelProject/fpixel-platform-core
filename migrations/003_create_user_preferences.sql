CREATE TABLE IF NOT EXISTS user_preferences (
  fpixel_uuid CHAR(36) NOT NULL,
  device_id VARCHAR(128) NOT NULL,
  schema_version VARCHAR(32) NOT NULL,
  preferences_json LONGTEXT NOT NULL,
  updated_at TIMESTAMP(3) NOT NULL,
  PRIMARY KEY (fpixel_uuid, device_id),
  KEY idx_user_preferences_updated_at (fpixel_uuid, updated_at DESC),
  CONSTRAINT chk_user_preferences_json CHECK (JSON_VALID(preferences_json)),
  CONSTRAINT fk_user_preferences_account
    FOREIGN KEY (fpixel_uuid) REFERENCES fpixel_accounts (fpixel_uuid)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
