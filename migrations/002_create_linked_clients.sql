CREATE TABLE IF NOT EXISTS linked_clients (
  id CHAR(36) NOT NULL PRIMARY KEY,
  fpixel_uuid CHAR(36) NOT NULL,
  client_type ENUM('java', 'bedrock') NOT NULL,
  legacy_uuid VARCHAR(64) NOT NULL,
  external_username VARCHAR(32) NULL,
  legacy_source ENUM('fpixel_v2', 'manual_link') NOT NULL DEFAULT 'fpixel_v2',
  claimed_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_linked_clients_type_legacy (client_type, legacy_uuid),
  KEY idx_linked_clients_fpixel_uuid (fpixel_uuid),
  CONSTRAINT fk_linked_clients_account
    FOREIGN KEY (fpixel_uuid) REFERENCES fpixel_accounts (fpixel_uuid)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
