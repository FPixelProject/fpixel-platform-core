import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { gzipNbtCompound, NbtTagType } from "../v2-migration/migrator/nbt-parser.js";
import { isLobbyItem } from "../v2-migration/migrator/lobby-filter.js";
import { parseSurvivalProfile } from "../v2-migration/migrator/survival-parser.js";
import { runV2Migration } from "../v2-migration/migrator/runner.js";
import { parseRanksFile, parseUserdata } from "../v2-migration/migrator/userdata-parser.js";
import { InMemoryDatabase } from "./helpers.js";

function writeFile(target: string, content: string | Buffer) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

function buildBukkit41SlotYaml(opts: {
  swordName: string;
  level: number;
  withLobbyItems?: boolean;
  includeEnderPickaxe?: boolean;
}): string {
  const slots: string[] = [];
  // Slot 0: Sword with SnakeYAML anchor & Paper 26.3 Data Components
  slots.push(`  - &id001
    ==: org.bukkit.inventory.ItemStack
    DataVersion: 5023
    id: minecraft:diamond_sword
    count: 1
    components:
      minecraft:custom_name: '{"text":"${opts.swordName}"}'
      minecraft:enchantments: '{"minecraft:sharpness":5}'`);

  if (opts.withLobbyItems) {
    slots.push(`  - ==: org.bukkit.inventory.ItemStack
    DataVersion: 5023
    id: minecraft:compass
    count: 1
    components:
      minecraft:custom_name: '{"text":"§aGame Navigator"}'`);
    slots.push(`  - ==: org.bukkit.inventory.ItemStack
    DataVersion: 5023
    id: minecraft:nether_star
    count: 1
    components:
      minecraft:custom_name: '{"text":"Quick Menu"}'`);
  } else {
    slots.push(`  - null`);
    slots.push(`  - null`);
  }

  for (let i = 3; i < 36; i += 1) {
    slots.push(`  - null`);
  }
  // Slots 36..39: armor (boots..helmet) duplicated in 41-slot Bukkit inventory
  slots.push(`  - &id002
    ==: org.bukkit.inventory.ItemStack
    DataVersion: 5023
    id: minecraft:netherite_boots
    count: 1
    components: {}`);
  slots.push(`  - null`);
  slots.push(`  - null`);
  slots.push(`  - null`);
  // Slot 40: offhand
  slots.push(`  - &id003
    ==: org.bukkit.inventory.ItemStack
    DataVersion: 5023
    id: minecraft:shield
    count: 1
    components: {}`);

  const enderLine = opts.includeEnderPickaxe
    ? `  - ==: org.bukkit.inventory.ItemStack
    DataVersion: 5023
    id: minecraft:netherite_pickaxe
    count: 1
    components:
      minecraft:enchantments: '{"minecraft:efficiency":5}'`
    : `  - null`;

  return `DataVersion: 5023
schema_version: 1
level: ${opts.level}
exp: 0.75
health: 20.0
food: 20
inventory:
${slots.join("\n")}
armor:
  - *id002
  - null
  - null
  - null
offhand: *id003
enderchest:
${enderLine}
`;
}

test("isLobbyItem filters Fpixel2 hub selector items while keeping real survival items", () => {
  assert.equal(
    isLobbyItem({
      item_id: "minecraft:compass",
      components: { "minecraft:custom_name": '{"text":"§bGame Navigator"}' },
    }),
    true,
  );
  assert.equal(
    isLobbyItem({
      item_id: "minecraft:player_head",
      components: { "minecraft:custom_name": "My Profile" },
    }),
    true,
  );
  assert.equal(
    isLobbyItem({
      item_id: "minecraft:lime_dye",
      components: { "minecraft:custom_name": "Players: Visible" },
    }),
    true,
  );
  assert.equal(
    isLobbyItem({
      item_id: "minecraft:nether_star",
      components: { "minecraft:custom_name": "Quick Menu" },
    }),
    true,
  );
  assert.equal(
    isLobbyItem({
      item_id: "minecraft:compass",
      components: { "minecraft:custom_name": "Recovery Compass" },
    }),
    false,
  );
});

test("survival parser resolves SnakeYAML anchors, 41-slot dedup, fallbacks, and gzipped NBT .dat", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fpixel2-parser-"));
  const serverDir = path.join(tmp, "server");

  try {
    const yamlUuid = "150c93d2-8bb4-324d-bb3f-28a55111e649";
    writeFile(
      path.join(serverDir, "plugins/FPixelCore/survival_data", `${yamlUuid}.yml`),
      buildBukkit41SlotYaml({
        swordName: "Jay Blade",
        level: 70,
        withLobbyItems: true,
        includeEnderPickaxe: true,
      }),
    );

    const yamlProfile = parseSurvivalProfile(serverDir, yamlUuid);
    assert.ok(yamlProfile);
    assert.equal(yamlProfile.source, "survival_data_yml");
    assert.equal(yamlProfile.xpLevel, 70);
    // Lobby compass & nether_star were filtered out; only sword remains in main inventory
    assert.equal(yamlProfile.inventory.length, 1);
    assert.equal(yamlProfile.inventory[0].item_id, "minecraft:diamond_sword");
    assert.deepEqual(yamlProfile.inventory[0].components["minecraft:enchantments"], {
      "minecraft:sharpness": 5,
    });
    // Armor (via *id002 alias) and offhand (via *id003 alias) are NOT duplicated into main inventory
    assert.equal(yamlProfile.armor.length, 1);
    assert.equal(yamlProfile.armor[0].item_id, "minecraft:netherite_boots");
    assert.equal(yamlProfile.offhand?.item_id, "minecraft:shield");
    assert.equal(yamlProfile.enderChest.length, 1);
    assert.equal(yamlProfile.enderChest[0].item_id, "minecraft:netherite_pickaxe");

    // Fallback 1: .yml.bak
    const bakUuid = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    writeFile(
      path.join(serverDir, "plugins/FPixelCore/survival_data", `${bakUuid}.yml.bak`),
      buildBukkit41SlotYaml({ swordName: "Backup Blade", level: 22 }),
    );
    const bakProfile = parseSurvivalProfile(serverDir, bakUuid);
    assert.equal(bakProfile?.source, "survival_data_bak");
    assert.equal(bakProfile?.xpLevel, 22);

    // Fallback 2: survival_data_seed
    const seedUuid = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    writeFile(
      path.join(serverDir, "survival_data_seed", `${seedUuid}.yml`),
      buildBukkit41SlotYaml({ swordName: "Seed Blade", level: 15 }),
    );
    const seedProfile = parseSurvivalProfile(serverDir, seedUuid);
    assert.equal(seedProfile?.source, "survival_data_seed");
    assert.equal(seedProfile?.xpLevel, 15);

    // Fallback 3: imported/*.json
    const impUuid = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    writeFile(
      path.join(serverDir, "plugins/FPixelCore/survival_data/imported/legacy.json"),
      JSON.stringify({
        username: "LegacyUser",
        old_uuid: impUuid,
        level: 33,
        exp: 0.5,
        health: 20,
        food: 18,
        inventory: [
          { id: "minecraft:iron_pickaxe", count: 1, components: {} },
        ],
        equipment: {
          feet: { id: "minecraft:iron_boots", count: 1, components: {} },
          offhand: { id: "minecraft:totem_of_undying", count: 1, components: {} },
        },
      }),
    );
    const impProfile = parseSurvivalProfile(serverDir, impUuid);
    assert.equal(impProfile?.source, "imported_json");
    assert.equal(impProfile?.xpLevel, 33);
    assert.equal(impProfile?.offhand?.item_id, "minecraft:totem_of_undying");

    // Fallback 4: gzipped binary NBT .dat (DataVersion 5023) + lobby item filter + corrupt dump ignored
    const nbtUuid = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const nbtBytes = gzipNbtCompound("", {
      DataVersion: { type: "int", value: 5023 },
      XpLevel: { type: "int", value: 41 },
      XpP: { type: "float", value: 0.25 },
      Health: { type: "double", value: 19.5 },
      foodLevel: { type: "int", value: 18 },
      Inventory: {
        type: "list",
        elementType: NbtTagType.Compound,
        value: [
          {
            type: "compound",
            value: {
              Slot: { type: "byte", value: 0 },
              id: { type: "string", value: "minecraft:compass" },
              count: { type: "int", value: 1 },
              components: {
                type: "compound",
                value: {
                  "minecraft:custom_name": { type: "string", value: '{"text":"Game Navigator"}' },
                },
              },
            },
          },
          {
            type: "compound",
            value: {
              Slot: { type: "byte", value: 4 },
              id: { type: "string", value: "minecraft:elytra" },
              count: { type: "int", value: 1 },
              components: {
                type: "compound",
                value: {
                  "minecraft:damage": { type: "int", value: 12 },
                },
              },
            },
          },
        ],
      },
      equipment: {
        type: "compound",
        value: {
          head: {
            type: "compound",
            value: {
              id: { type: "string", value: "minecraft:diamond_helmet" },
              count: { type: "int", value: 1 },
            },
          },
        },
      },
      EnderItems: {
        type: "list",
        elementType: NbtTagType.Compound,
        value: [
          {
            type: "compound",
            value: {
              Slot: { type: "byte", value: 0 },
              id: { type: "string", value: "minecraft:shulker_box" },
              count: { type: "int", value: 1 },
            },
          },
        ],
      },
    });
    writeFile(path.join(serverDir, "world/players/data", `${nbtUuid}.dat`), nbtBytes);
    // Temp/corrupt dump file must be ignored by strict UUID filename matching
    writeFile(
      path.join(serverDir, "world/players/data", `${nbtUuid}-8822141881354560385.dat`),
      Buffer.from("corrupt"),
    );

    const nbtProfile = parseSurvivalProfile(serverDir, nbtUuid);
    assert.equal(nbtProfile?.source, "vanilla_nbt_dat");
    assert.equal(nbtProfile?.dataVersion, 5023);
    assert.equal(nbtProfile?.xpLevel, 41);
    assert.equal(nbtProfile?.inventory.length, 1);
    assert.equal(nbtProfile?.inventory[0].item_id, "minecraft:elytra");
    assert.equal(nbtProfile?.inventory[0].slot, 4);
    assert.equal(nbtProfile?.armor[0].item_id, "minecraft:diamond_helmet");
    assert.equal(nbtProfile?.enderChest[0].item_id, "minecraft:shulker_box");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("merge engine & runner deduplicate clones, merge Java+Bedrock stats/ranks/vault, and stay idempotent", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fpixel2-merge-"));
  const serverDir = path.join(tmp, "server");

  try {
    const fpixelUuid = "01941234-5678-7abc-8def-0123456789ab";
    const javaV3Uuid = "a136f80f-129f-301e-8f30-aed0a221d13e";
    const javaV4CloneUuid = "5b1b0551-cb77-4973-b3f8-306f4292fd0b";
    const bedrockXuid = "2535421957804535";
    const bedrockFloodgateUuid = "00000000-0000-0000-0009-01f3ed2691f7";
    const unclaimedUuid = "99999999-9999-4999-8999-999999999999";

    // Ranks: Java v3 has VIP (50), Bedrock has MODERATOR (80) via .Smileygaming27
    writeFile(
      path.join(serverDir, "plugins/FPixelCore/ranks.yml"),
      `ranks:\n  ${javaV3Uuid}: VIP\n  ".smileygaming27": MOD\n`,
    );

    // Java v3 & Java v4 share IDENTICAL cloned survival_data (lvl 55) + identical userdata
    const javaCloneYaml = buildBukkit41SlotYaml({
      swordName: "Java Main Sword",
      level: 55,
      includeEnderPickaxe: true,
    });
    writeFile(path.join(serverDir, "plugins/FPixelCore/survival_data", `${javaV3Uuid}.yml`), javaCloneYaml);
    writeFile(path.join(serverDir, "plugins/FPixelCore/survival_data", `${javaV4CloneUuid}.yml`), javaCloneYaml);

    const javaUserdata = `name: SmileyGaming27
coins: 500
level: 12
experience: 1200.5
secrets:
  - lobby_cave
stats:
  bedwars:
    wins: 4
    losses: 2
    kills: 15
    finalKills: 6
    bedsBroken: 3
  tntrun:
    wins: 2
    losses: 5
  sumo:
    wins: 7
    losses: 1
    streak: 5
  murdermystery:
    wins: 1
  prophunt:
    wins: 2
`;
    writeFile(path.join(serverDir, "plugins/FPixelCore/userdata", `${javaV3Uuid}.yml`), javaUserdata);
    writeFile(path.join(serverDir, "plugins/FPixelCore/userdata", `${javaV4CloneUuid}.yml`), javaUserdata);

    // Bedrock Floodgate profile has DIFFERENT survival inventory (lvl 8) & separate userdata
    writeFile(
      path.join(serverDir, "plugins/FPixelCore/survival_data", `${bedrockFloodgateUuid}.yml`),
      buildBukkit41SlotYaml({
        swordName: "Bedrock Backup Sword",
        level: 8,
        includeEnderPickaxe: true,
      }),
    );
    writeFile(
      path.join(serverDir, "plugins/FPixelCore/userdata", `${bedrockFloodgateUuid}.yml`),
      `name: .Smileygaming27
coins: 250
level: 18
experience: 900.0
secrets:
  - parkour_top
stats:
  bedwars:
    wins: 3
    losses: 1
    kills: 10
    finalKills: 4
    bedsBroken: 2
  tntrun:
    wins: 1
    losses: 0
  sumo:
    wins: 2
    losses: 3
    streak: 9
  murdermystery:
    wins: 4
  prophunt:
    wins: 1
`,
    );

    // Unclaimed profile on disk
    writeFile(
      path.join(serverDir, "plugins/FPixelCore/userdata", `${unclaimedUuid}.yml`),
      `name: UnclaimedOldPlayer\ncoins: 100\nlevel: 1\n`,
    );

    // Quick sanity check on userdata/ranks parsers
    assert.equal(parseRanksFile(serverDir).get("smileygaming27")?.rankId, "MODERATOR");
    assert.equal(parseUserdata(serverDir, bedrockFloodgateUuid)?.coins, 250);

    // Populate InMemoryDatabase with linked_clients
    const db = new InMemoryDatabase();
    const now = new Date();
    db.linkedClients.push(
      {
        id: "link-1",
        fpixel_uuid: fpixelUuid,
        client_type: "java",
        legacy_uuid: javaV3Uuid,
        external_username: "SmileyGaming27",
        legacy_source: "fpixel_v2",
        claimed_at: now,
      },
      {
        id: "link-2",
        fpixel_uuid: fpixelUuid,
        client_type: "java",
        legacy_uuid: javaV4CloneUuid,
        external_username: "SmileyGaming27",
        legacy_source: "fpixel_v2",
        claimed_at: now,
      },
      {
        id: "link-3",
        fpixel_uuid: fpixelUuid,
        client_type: "bedrock",
        legacy_uuid: bedrockXuid,
        external_username: ".Smileygaming27",
        legacy_source: "fpixel_v2",
        claimed_at: now,
      },
    );

    // 1. Dry-run discovers unclaimed profile & reports zero DB writes
    const dryReport = await runV2Migration({ sourceDir: tmp, dryRun: true, db });
    assert.equal(dryReport.dryRun, true);
    assert.deepEqual(dryReport.unclaimedV2Uuids, [unclaimedUuid]);
    assert.equal(dryReport.clonesDeduplicated, 1);
    assert.equal(db.profilesV3.size, 0);
    assert.equal(db.inventoriesV3.size, 0);
    assert.equal(db.vaultItems.length, 0);

    // 2. Real run persists merged profile, primary inventory, and secondary Bedrock vault items
    const run1 = await runV2Migration({ sourceDir: tmp, dryRun: false, db });
    assert.equal(run1.profilesWritten, 1);
    assert.equal(run1.inventoriesWritten, 1);
    assert.equal(run1.vaultBatchesCreated, 2); // Bedrock survival_inventory + Bedrock ender_chest
    assert.equal(run1.vaultBatchesSkipped, 0);

    const savedProfile = db.profilesV3.get(fpixelUuid)!;
    assert.equal(savedProfile.rank_id, "MODERATOR");
    assert.equal(savedProfile.rank_weight, 80);
    // Coins = 500 (Java, clone skipped) + 250 (Bedrock) = 750
    assert.equal(savedProfile.coins, 750);
    assert.equal(savedProfile.level, 18);
    const savedStats = JSON.parse(savedProfile.stats_json);
    assert.equal(savedStats.bedwars.wins, 7); // 4 + 3 (clone NOT double counted)
    assert.equal(savedStats.sumo.streak, 9); // MAX(5, 9)
    assert.equal(savedStats.murdermystery.wins, 5);
    assert.equal(savedStats.prophunt.wins, 3);
    assert.deepEqual(savedStats.secrets, ["lobby_cave", "parkour_top"]);

    const savedInv = db.inventoriesV3.get(fpixelUuid)!;
    assert.equal(savedInv.source_client_type, "java");
    assert.equal(savedInv.xp_level, 55);

    assert.equal(db.vaultItems.length, 2);
    assert.ok(db.vaultItems.every((v) => v.source_client_type === "bedrock" && v.source_legacy_uuid === bedrockXuid));

    // 3. Re-running migration is 100% idempotent (0 profiles, 0 inventories, 0 new vault rows)
    const run2 = await runV2Migration({ sourceDir: tmp, dryRun: false, db });
    assert.equal(run2.profilesWritten, 0);
    assert.equal(run2.inventoriesWritten, 0);
    assert.equal(run2.vaultBatchesCreated, 0);
    assert.equal(run2.vaultBatchesSkipped, 2);
    assert.equal(db.vaultItems.length, 2);
    assert.equal(db.profilesV3.get(fpixelUuid)!.coins, 750);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
