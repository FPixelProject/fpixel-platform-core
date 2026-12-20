CREATE TABLE IF NOT EXISTS friendships (
  id CHAR(36) NOT NULL PRIMARY KEY,
  requester_fpixel_uuid CHAR(36) NOT NULL,
  addressee_fpixel_uuid CHAR(36) NOT NULL,
  status ENUM('pending', 'accepted', 'declined') NOT NULL DEFAULT 'pending',
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_friendships_pair (requester_fpixel_uuid, addressee_fpixel_uuid),
  KEY idx_friendships_addressee_status (addressee_fpixel_uuid, status),
  KEY idx_friendships_requester_status (requester_fpixel_uuid, status),
  CONSTRAINT fk_friendships_requester
    FOREIGN KEY (requester_fpixel_uuid) REFERENCES fpixel_accounts (fpixel_uuid)
    ON DELETE CASCADE,
  CONSTRAINT fk_friendships_addressee
    FOREIGN KEY (addressee_fpixel_uuid) REFERENCES fpixel_accounts (fpixel_uuid)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
