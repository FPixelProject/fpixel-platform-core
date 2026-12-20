import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createTestApp } from "./helpers.js";

describe("GET /me/profile", () => {
  it("requires authentication", async () => {
    const { app } = createTestApp();
    try {
      const res = await app.inject({
        method: "GET",
        url: "/me/profile",
      });
      assert.equal(res.statusCode, 401);
    } finally {
      await app.close();
    }
  });

  it("returns real profile, rank, stats, and vault counts without hardcoded PLAYER fallback", async () => {
    const { app, db } = createTestApp();
    try {
      const reg = await app.inject({
        method: "POST",
        url: "/auth/register",
        payload: {
          username: "Jay_V0",
          email: "jay@famverrijt.nl",
          password: "StrongPassword123!",
          device_id: "test-device",
          os: "macos",
        },
      });
      assert.equal(reg.statusCode, 201);
      const { account, session } = reg.json() as {
        account: { fpixel_uuid: string };
        session: { access_token: string };
      };

      // Before player_profiles_v3 exists, rank_id must be null (no hardcoded 'PLAYER')
      const emptyRes = await app.inject({
        method: "GET",
        url: "/me/profile",
        headers: { authorization: `Bearer ${session.access_token}` },
      });
      assert.equal(emptyRes.statusCode, 200);
      const emptyBody = emptyRes.json() as Record<string, unknown>;
      assert.equal(emptyBody.rank_id, null);
      assert.equal(emptyBody.rank_weight, null);
      assert.equal(emptyBody.coins, 0);
      assert.deepEqual(emptyBody.vault, { total: 0, unclaimed: 0 });

      // Seed real migrated profile + vault items
      db.profilesV3.set(account.fpixel_uuid, {
        fpixel_uuid: account.fpixel_uuid,
        rank_id: "OWNER",
        rank_weight: 100,
        coins: 500,
        level: 4,
        experience: 0,
        stats_json: JSON.stringify({
          bedwars: { wins: 1, losses: 0, kills: 0, finalKills: 0, bedsBroken: 1 },
        }),
        source_checksum: "a".repeat(64),
      });
      db.vaultItems.push(
        {
          id: "11111111-1111-4111-8111-111111111111",
          fpixel_uuid: account.fpixel_uuid,
          idempotency_key: "b".repeat(64),
          source_client_type: "java",
          source_legacy_uuid: "legacy-1",
          container_type: "survival_inventory",
          data_version: 5023,
          items_json: "[]",
          claimed_at: null,
        },
        {
          id: "22222222-2222-4222-8222-222222222222",
          fpixel_uuid: account.fpixel_uuid,
          idempotency_key: "c".repeat(64),
          source_client_type: "bedrock",
          source_legacy_uuid: "legacy-2",
          container_type: "ender_chest",
          data_version: 5023,
          items_json: "[]",
          claimed_at: new Date(),
        },
      );

      const res = await app.inject({
        method: "GET",
        url: "/me/profile",
        headers: { authorization: `Bearer ${session.access_token}` },
      });
      assert.equal(res.statusCode, 200);
      const body = res.json() as {
        fpixel_uuid: string;
        username: string;
        email: string;
        rank_id: string | null;
        rank_weight: number | null;
        coins: number;
        level: number;
        experience: number;
        stats: Record<string, Record<string, number>>;
        vault: { total: number; unclaimed: number };
      };
      assert.equal(body.fpixel_uuid, account.fpixel_uuid);
      assert.equal(body.username, "Jay_V0");
      assert.equal(body.email, "jay@famverrijt.nl");
      assert.equal(body.rank_id, "OWNER");
      assert.equal(body.rank_weight, 100);
      assert.equal(body.coins, 500);
      assert.equal(body.level, 4);
      assert.equal(body.experience, 0);
      assert.deepEqual(body.stats, {
        bedwars: { wins: 1, losses: 0, kills: 0, finalKills: 0, bedsBroken: 1 },
      });
      assert.equal("stats_json" in body, false);
      assert.deepEqual(body.vault, { total: 2, unclaimed: 1 });
    } finally {
      await app.close();
    }
  });
});
