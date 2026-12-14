import crypto from "node:crypto";
import type { DatabasePool } from "../../db/mariadb.js";
import type { LinkedClientRecord, MergedPlayerMigration } from "./types.js";

export async function loadLinkedClientsGrouped(
  db: DatabasePool,
): Promise<Map<string, LinkedClientRecord[]>> {
  const [rows] = await db.query<{
    id: string;
    fpixel_uuid: string;
    client_type: "java" | "bedrock";
    legacy_uuid: string;
    external_username: string | null;
  }>(
    `SELECT id, fpixel_uuid, client_type, legacy_uuid, external_username
     FROM linked_clients
     ORDER BY claimed_at ASC, id ASC`,
  );

  const grouped = new Map<string, LinkedClientRecord[]>();
  for (const row of rows) {
    const list = grouped.get(row.fpixel_uuid) ?? [];
    list.push({
      link_id: row.id,
      fpixel_uuid: row.fpixel_uuid,
      client_type: row.client_type,
      external_id: row.legacy_uuid,
      external_username: row.external_username,
    });
    grouped.set(row.fpixel_uuid, list);
  }
  return grouped;
}

export interface PersistResult {
  profileWritten: boolean;
  inventoryWritten: boolean;
  vaultCreated: number;
  vaultSkipped: number;
}

export async function persistMergedMigration(
  db: DatabasePool,
  migration: MergedPlayerMigration,
): Promise<PersistResult> {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    let profileWritten = false;
    const [existingProfile] = await conn.query<{ source_checksum: string }>(
      "SELECT source_checksum FROM player_profiles_v3 WHERE fpixel_uuid = ? LIMIT 1",
      [migration.fpixel_uuid],
    );

    if (
      existingProfile.length === 0 ||
      existingProfile[0].source_checksum !== migration.profileChecksum
    ) {
      await conn.execute(
        `INSERT INTO player_profiles_v3
           (fpixel_uuid, rank_id, rank_weight, coins, level, experience, stats_json, source_checksum)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           rank_id = VALUES(rank_id),
           rank_weight = VALUES(rank_weight),
           coins = VALUES(coins),
           level = VALUES(level),
           experience = VALUES(experience),
           stats_json = VALUES(stats_json),
           source_checksum = VALUES(source_checksum)`,
        [
          migration.fpixel_uuid,
          migration.rank.rankId,
          migration.rank.rankWeight,
          migration.coins,
          migration.level,
          migration.experience,
          JSON.stringify({
            ...migration.stats,
            secrets: migration.secrets,
          }),
          migration.profileChecksum,
        ],
      );
      profileWritten = true;
    }

    let inventoryWritten = false;
    if (migration.primaryInventory) {
      const p = migration.primaryInventory;
      const [existingInv] = await conn.query<{ source_checksum: string }>(
        "SELECT source_checksum FROM player_inventories_v3 WHERE fpixel_uuid = ? LIMIT 1",
        [migration.fpixel_uuid],
      );

      if (existingInv.length === 0 || existingInv[0].source_checksum !== p.checksum) {
        await conn.execute(
          `INSERT INTO player_inventories_v3
             (fpixel_uuid, source_legacy_uuid, source_client_type, data_version, inventory_json, armor_json, offhand_json, ender_chest_json, xp_level, xp_progress, health, food_level, source_checksum)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE
             source_legacy_uuid = VALUES(source_legacy_uuid),
             source_client_type = VALUES(source_client_type),
             data_version = VALUES(data_version),
             inventory_json = VALUES(inventory_json),
             armor_json = VALUES(armor_json),
             offhand_json = VALUES(offhand_json),
             ender_chest_json = VALUES(ender_chest_json),
             xp_level = VALUES(xp_level),
             xp_progress = VALUES(xp_progress),
             health = VALUES(health),
             food_level = VALUES(food_level),
             source_checksum = VALUES(source_checksum)`,
          [
            migration.fpixel_uuid,
            p.sourceLegacyUuid,
            p.sourceClientType,
            p.snapshot.dataVersion,
            JSON.stringify(p.snapshot.inventory),
            JSON.stringify(p.snapshot.armor),
            p.snapshot.offhand ? JSON.stringify(p.snapshot.offhand) : null,
            JSON.stringify(p.snapshot.enderChest),
            p.snapshot.xpLevel,
            p.snapshot.xpProgress,
            p.snapshot.health,
            p.snapshot.foodLevel,
            p.checksum,
          ],
        );
        inventoryWritten = true;
      }
    }

    let vaultCreated = 0;
    let vaultSkipped = 0;

    for (const batch of migration.vaultBatches) {
      const [res] = await conn.execute(
        `INSERT IGNORE INTO migration_vault_items
           (id, fpixel_uuid, idempotency_key, source_client_type, source_legacy_uuid, container_type, data_version, items_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          crypto.randomUUID(),
          migration.fpixel_uuid,
          batch.idempotency_key,
          batch.source_client_type,
          batch.source_legacy_uuid,
          batch.container_type,
          batch.data_version,
          JSON.stringify(batch.items),
        ],
      );
      if (res.affectedRows > 0) {
        vaultCreated += 1;
      } else {
        vaultSkipped += 1;
      }
    }

    await conn.commit();
    return {
      profileWritten,
      inventoryWritten,
      vaultCreated,
      vaultSkipped,
    };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}
