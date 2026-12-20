import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createTestApp } from "./helpers.js";

describe("cloud-worlds REST endpoints", () => {
  it("requires authentication on GET /cloud-worlds", async () => {
    const { app } = createTestApp();
    try {
      const res = await app.inject({
        method: "GET",
        url: "/cloud-worlds",
      });
      assert.equal(res.statusCode, 401);
    } finally {
      await app.close();
    }
  });

  it("returns enriched owner/members with username, rank_id, and migrated status", async () => {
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

      const legacyUuid = "d6b69714-fadc-11f1-a39e-6add71b96032";
      db.accounts.push({
        fpixel_uuid: legacyUuid,
        username: "minnieheks",
        email: "minnieheks@fpixel.local",
        password_hash: "hashed",
        created_at: new Date(),
        updated_at: new Date(),
      });
      db.profilesV3.set(account.fpixel_uuid, {
        fpixel_uuid: account.fpixel_uuid,
        rank_id: "OWNER",
        rank_weight: 100,
        coins: 500,
        level: 4,
        experience: 0,
        stats_json: "{}",
        source_checksum: "a".repeat(64),
      });
      db.profilesV3.set(legacyUuid, {
        fpixel_uuid: legacyUuid,
        rank_id: "ADMIN",
        rank_weight: 90,
        coins: 0,
        level: 0,
        experience: 0,
        stats_json: "{}",
        source_checksum: "b".repeat(64),
      });

      const worldId = "6221396b-fadb-11f1-a39e-6add71b96032";
      db.cloudWorlds.push({
        world_id: worldId,
        owner_fpixel_uuid: account.fpixel_uuid,
        name: "Local Dev World",
        description: "Test world",
        template_id: "vanilla-survival",
        state: "sleeping",
        max_players: 12,
        idle_sleep_seconds: 300,
        members_json: JSON.stringify([
          { fpixel_uuid: account.fpixel_uuid, role: "owner" },
          { fpixel_uuid: legacyUuid, role: "member" },
        ]),
        storage_size_bytes: 1048576,
        last_active_at: new Date(),
        created_at: new Date(),
      });

      const listRes = await app.inject({
        method: "GET",
        url: "/cloud-worlds",
        headers: { authorization: `Bearer ${session.access_token}` },
      });
      assert.equal(listRes.statusCode, 200);
      const listBody = listRes.json() as {
        worlds: Array<{
          name: string;
          storage_size_bytes: number;
          owner: { fpixel_uuid: string; username: string | null; rank_id: string | null; migrated: boolean };
          members: Array<{
            fpixel_uuid: string;
            role: string;
            username: string | null;
            rank_id: string | null;
            migrated: boolean;
          }>;
        }>;
      };
      assert.equal(listBody.worlds.length, 1);
      const world = listBody.worlds[0];
      assert.equal(world.name, "Local Dev World");
      assert.equal("members_json" in world, false);
      assert.equal(world.storage_size_bytes, 1048576);
      assert.deepEqual(world.owner, {
        fpixel_uuid: account.fpixel_uuid,
        username: "Jay_V0",
        rank_id: "OWNER",
        rank_weight: 100,
        migrated: true,
      });
      assert.equal(world.members.length, 2);
      assert.deepEqual(world.members[1], {
        fpixel_uuid: legacyUuid,
        role: "member",
        username: "minnieheks",
        rank_id: "ADMIN",
        rank_weight: 90,
        migrated: false,
      });

      const startRes = await app.inject({
        method: "POST",
        url: `/cloud-worlds/${worldId}/start`,
        headers: { authorization: `Bearer ${session.access_token}` },
      });
      assert.equal(startRes.statusCode, 200);
      const startBody = startRes.json() as {
        world: { state: string; owner: { username: string | null; migrated: boolean } };
        engine_synced: boolean;
      };
      assert.equal(startBody.world.state, "active");
      assert.equal(startBody.world.owner.username, "Jay_V0");
      assert.equal(startBody.world.owner.migrated, true);
      assert.equal(startBody.engine_synced, false);

      const sleepRes = await app.inject({
        method: "POST",
        url: `/cloud-worlds/${worldId}/sleep`,
        headers: { authorization: `Bearer ${session.access_token}` },
      });
      assert.equal(sleepRes.statusCode, 200);
      const sleepBody = sleepRes.json() as {
        world: { state: string };
      };
      assert.equal(sleepBody.world.state, "sleeping");
    } finally {
      await app.close();
    }
  });

  it("allows members to start a world but restricts PATCH settings to owner (403)", async () => {
    const { app, db } = createTestApp();
    try {
      const regOwner = await app.inject({
        method: "POST",
        url: "/auth/register",
        payload: {
          username: "WorldOwner",
          email: "owner@fpixel.test",
          password: "StrongPassword123!",
          device_id: "dev-owner",
          os: "macos",
        },
      });
      const regMember = await app.inject({
        method: "POST",
        url: "/auth/register",
        payload: {
          username: "WorldMember",
          email: "member@fpixel.test",
          password: "StrongPassword123!",
          device_id: "dev-member",
          os: "windows",
        },
      });
      assert.equal(regOwner.statusCode, 201);
      assert.equal(regMember.statusCode, 201);

      const owner = regOwner.json() as { account: { fpixel_uuid: string }; session: { access_token: string } };
      const member = regMember.json() as { account: { fpixel_uuid: string }; session: { access_token: string } };

      const worldId = "33333333-3333-4333-8333-333333333301";
      db.cloudWorlds.push({
        world_id: worldId,
        owner_fpixel_uuid: owner.account.fpixel_uuid,
        name: "Shared World",
        description: null,
        template_id: "vanilla-survival",
        state: "sleeping",
        max_players: 8,
        idle_sleep_seconds: 300,
        members_json: JSON.stringify([
          { fpixel_uuid: owner.account.fpixel_uuid, role: "owner" },
          { fpixel_uuid: member.account.fpixel_uuid, role: "member" },
        ]),
        storage_size_bytes: 1024,
        last_active_at: new Date(),
        created_at: new Date(),
      });

      // Member CAN start the world
      const startRes = await app.inject({
        method: "POST",
        url: `/cloud-worlds/${worldId}/start`,
        headers: { authorization: `Bearer ${member.session.access_token}` },
      });
      assert.equal(startRes.statusCode, 200);

      // Member CANNOT change world settings (403)
      const forbiddenPatch = await app.inject({
        method: "PATCH",
        url: `/cloud-worlds/${worldId}`,
        headers: { authorization: `Bearer ${member.session.access_token}` },
        payload: { idle_sleep_seconds: 900 },
      });
      assert.equal(forbiddenPatch.statusCode, 403);

      // Owner CAN change world settings (200)
      const ownerPatch = await app.inject({
        method: "PATCH",
        url: `/cloud-worlds/${worldId}`,
        headers: { authorization: `Bearer ${owner.session.access_token}` },
        payload: { idle_sleep_seconds: 900 },
      });
      assert.equal(ownerPatch.statusCode, 200);
      assert.equal(
        (ownerPatch.json() as { world: { idle_sleep_seconds: number } }).world.idle_sleep_seconds,
        900,
      );
    } finally {
      await app.close();
    }
  });
});
