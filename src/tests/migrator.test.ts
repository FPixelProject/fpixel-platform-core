import assert from "node:assert/strict";
import test from "node:test";
import { runMigrations } from "../db/migrator.js";
import { InMemoryDatabase } from "./helpers.js";

test("migrator applies SQL migrations in order, is idempotent, and detects tampering", async () => {
  const db = new InMemoryDatabase();

  const first = await runMigrations(db);
  assert.deepEqual(first.applied, [
    "001_create_fpixel_accounts.sql",
    "002_create_linked_clients.sql",
    "003_create_user_preferences.sql",
    "004_create_v2_migration_vault.sql",
    "005_create_player_skins.sql",
    "006_create_minigame_maps.sql",
    "007_create_friendships.sql",
    "008_add_cloud_world_endpoint.sql",
    "009_singleplayer_and_guest_invites.sql",
    "010_world_seed_and_settings.sql",
    "011_minigame_map_lifecycle.sql",
  ]);
  assert.deepEqual(first.skipped, []);

  // Second run skips all applied migrations
  const second = await runMigrations(db);
  assert.deepEqual(second.applied, []);
  assert.deepEqual(second.skipped, first.applied);

  // Tampering with checksum throws
  db.appliedMigrations.set("001_create_fpixel_accounts.sql", "tampered_checksum");
  await assert.rejects(() => runMigrations(db), /Migration checksum mismatch/);
});
