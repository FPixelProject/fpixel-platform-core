ALTER TABLE cloud_worlds
  ADD COLUMN IF NOT EXISTS world_kind ENUM('realm', 'singleplayer') NOT NULL DEFAULT 'realm' AFTER template_id;

CREATE TABLE IF NOT EXISTS world_guest_invites (
  invite_id CHAR(36) PRIMARY KEY,
  world_id CHAR(36) NOT NULL,
  host_fpixel_uuid CHAR(36) NOT NULL,
  guest_fpixel_uuid CHAR(36) NOT NULL,
  tunnel_token VARCHAR(64) NOT NULL UNIQUE,
  status ENUM('pending', 'consumed', 'revoked') NOT NULL DEFAULT 'pending',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  expires_at DATETIME(3) NOT NULL,
  consumed_at DATETIME(3) NULL,
  INDEX idx_guest_invites_guest (guest_fpixel_uuid, status),
  INDEX idx_guest_invites_host (host_fpixel_uuid, status),
  INDEX idx_guest_invites_world (world_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
