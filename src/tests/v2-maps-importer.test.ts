import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ResultSetHeader } from "mysql2/promise";
import type { DatabasePool } from "../db/mariadb.js";
import {
  deterministicMapUuid,
  extractMarkerCounts,
  floodgateUuidToXuid,
  importV2CustomMaps,
  isSystemGeneratedMap,
  normalizeGamemode,
  normalizeStatus,
  resolveOwnerAccount,
  type AccountLookupRow,
  type LinkedClientLookupRow,
  type V2CustomMapEntry,
} from "../modules/maps/v2-maps-importer.js";

function createMockDb(accounts: AccountLookupRow[], linkedClients: LinkedClientLookupRow[]) {
  const executed: Array<{ sql: string; params: unknown[] }> = [];
  const db: DatabasePool = {
    async query<T>(sql: string) {
      if (sql.includes("FROM fpixel_accounts")) {
        return [accounts as unknown as T[], []];
      }
      if (sql.includes("FROM linked_clients")) {
        return [linkedClients as unknown as T[], []];
      }
      return [[] as T[], []];
    },
    async execute(sql: string, params: unknown[] = []) {
      executed.push({ sql, params });
      return [{ affectedRows: 1 } as ResultSetHeader, []];
    },
    async getConnection() {
      throw new Error("not implemented");
    },
    async ping() {},
    async end() {},
  };
  return { db, executed };
}

describe("v2-maps-importer", () => {
  const accounts: AccountLookupRow[] = [
    { fpixel_uuid: "2bf5868b-5810-305c-939b-022744b0e1ad", username: "OwnerDirect" },
    { fpixel_uuid: "aaaa1111-1111-4111-8111-111111111111", username: "JavaBuilder" },
    { fpixel_uuid: "bbbb2222-2222-4222-8222-222222222222", username: "BedrockBuilder" },
  ];
  const linkedClients: LinkedClientLookupRow[] = [
    {
      fpixel_uuid: "aaaa1111-1111-4111-8111-111111111111",
      client_type: "java",
      legacy_uuid: "150c93d2-8bb4-324d-bb3f-28a55111e649",
      external_username: "JavaBuilder",
    },
    {
      fpixel_uuid: "bbbb2222-2222-4222-8222-222222222222",
      client_type: "bedrock",
      legacy_uuid: "2535471130814940",
      external_username: "BedrockBuilder",
    },
  ];

  it("generates deterministic idempotent UUIDv5 map IDs", () => {
    const id1 = deterministicMapUuid("sw-1731");
    const id2 = deterministicMapUuid("SW-1731");
    const id3 = deterministicMapUuid("sw-1885");
    assert.equal(id1, id2);
    assert.notEqual(id1, id3);
    assert.match(id1, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("converts Floodgate UUIDs to decimal XUIDs", () => {
    assert.equal(floodgateUuidToXuid("00000000-0000-0000-0009-01ff601729dc"), "2535471130814940");
    assert.equal(floodgateUuidToXuid("150c93d2-8bb4-324d-bb3f-28a55111e649"), null);
  });

  it("skips FPixel/system-generated and non-map_build worlds", () => {
    const base: V2CustomMapEntry = {
      id: "sys-1",
      name: "System Arena",
      gameType: "SKYWARS",
      creatorUuid: "150c93d2-8bb4-324d-bb3f-28a55111e649",
      creatorName: "FPixel",
      worldName: "map_build_sys-1",
    };
    assert.equal(isSystemGeneratedMap(base), "SYSTEM_GENERATED_CREATOR");
    assert.equal(isSystemGeneratedMap({ ...base, creatorName: "SYSTEM" }), "SYSTEM_GENERATED_CREATOR");
    assert.equal(
      isSystemGeneratedMap({ ...base, creatorName: "ValidUser", creatorUuid: "00000000-0000-0000-0000-000000000000" }),
      "SYSTEM_GENERATED_UUID",
    );
    assert.equal(
      isSystemGeneratedMap({ ...base, creatorName: "ValidUser", worldName: "Galaxy" }),
      "NON_BUILD_WORLD",
    );
    assert.equal(
      isSystemGeneratedMap({ ...base, creatorName: "ValidUser", worldName: "map_build_sw-123" }),
      null,
    );
  });

  it("resolves owners dynamically via direct UUID, legacy Java UUID, Floodgate XUID, and dot-stripped username", () => {
    assert.equal(
      resolveOwnerAccount(
        { id: "m1", name: "A", gameType: "SKYWARS", creatorUuid: "2bf5868b-5810-305c-939b-022744b0e1ad", creatorName: "Other", worldName: "map_build_m1" },
        accounts,
        linkedClients,
      )?.username,
      "OwnerDirect",
    );
    assert.equal(
      resolveOwnerAccount(
        { id: "m2", name: "B", gameType: "SKYWARS", creatorUuid: "150c93d2-8bb4-324d-bb3f-28a55111e649", creatorName: "OldName", worldName: "map_build_m2" },
        accounts,
        linkedClients,
      )?.username,
      "JavaBuilder",
    );
    assert.equal(
      resolveOwnerAccount(
        { id: "m3", name: "C", gameType: "MURDER_MYSTERY", creatorUuid: "00000000-0000-0000-0009-01ff601729dc", creatorName: ".BedrockAlt", worldName: "map_build_m3" },
        accounts,
        linkedClients,
      )?.username,
      "BedrockBuilder",
    );
    assert.equal(
      resolveOwnerAccount(
        { id: "m4", name: "D", gameType: "TNTRUN", creatorUuid: "51ccfa37-b463-37f5-b2af-57d704e00cc0", creatorName: ".bedrockbuilder", worldName: "map_build_m4" },
        accounts,
        linkedClients,
      )?.username,
      "BedrockBuilder",
    );
  });

  it("normalizes gamemodes, statuses, and extracts marker counts", () => {
    assert.equal(normalizeGamemode("SKYWARS"), "Skywars");
    assert.equal(normalizeGamemode("MURDER_MYSTERY"), "MurderMystery");
    assert.equal(normalizeGamemode("TNTRUN"), "TNTRun");
    assert.equal(normalizeStatus("APPROVED"), "approved");
    assert.equal(normalizeStatus("PENDING_REVIEW"), "in_review");
    assert.equal(normalizeStatus("ARCHIVED"), "draft");
    assert.equal(normalizeStatus("DRAFT"), "draft");

    assert.deepEqual(
      extractMarkerCounts({
        id: "m1",
        name: "Test",
        gameType: "SKYWARS",
        teamSpawns: ["a", "b"],
        midChests: ["c"],
        islandChests: [],
        spectatorSpawn: "w,0,65,0,0,0",
        waitingLobby: "",
      }),
      { team_spawns: 2, mid_chests: 1, spectator_spawn: 1 },
    );
  });

  it("imports valid player maps and skips system-generated or unowned maps", async () => {
    const { db, executed } = createMockDb(accounts, linkedClients);
    const summary = await importV2CustomMaps(db, {
      "sw-1": {
        id: "sw-1",
        name: "Player Arena",
        gameType: "SKYWARS",
        creatorUuid: "150c93d2-8bb4-324d-bb3f-28a55111e649",
        creatorName: "JavaBuilder",
        teamCount: 4,
        status: "APPROVED",
        worldName: "map_build_sw-1",
        teamSpawns: ["a", "b", "c", "d"],
        createdAt: 1795000000000,
        updatedAt: 1795000001000,
      },
      "sys-1": {
        id: "sys-1",
        name: "Galaxy",
        gameType: "SKYWARS",
        creatorUuid: "00000000-0000-0000-0000-000000000000",
        creatorName: "FPixel",
        worldName: "Galaxy",
      },
    });

    assert.equal(summary.total, 2);
    assert.equal(summary.imported.length, 1);
    assert.equal(summary.imported[0].ownerUsername, "JavaBuilder");
    assert.equal(summary.imported[0].gamemode, "Skywars");
    assert.equal(summary.imported[0].status, "approved");
    assert.equal(summary.skipped.length, 1);
    assert.equal(summary.skipped[0].reason, "SYSTEM_GENERATED_CREATOR");
    assert.equal(executed.length, 1);
    assert.ok(executed[0].sql.includes("INSERT INTO minigame_maps"));
    assert.ok(executed[0].sql.includes("ON DUPLICATE KEY UPDATE"));
  });
});
