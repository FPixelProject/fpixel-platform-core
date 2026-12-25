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
        payload: {
          idle_sleep_seconds: 900,
          settings: { gamemode: "Survival", pvp: true },
        },
      });
      assert.equal(ownerPatch.statusCode, 200);
      assert.equal(
        (ownerPatch.json() as { world: { idle_sleep_seconds: number } }).world.idle_sleep_seconds,
        900,
      );

      // Owner can add/remove world packages without erasing existing gamerules
      const addPkgRes = await app.inject({
        method: "PATCH",
        url: `/cloud-worlds/${worldId}`,
        headers: { authorization: `Bearer ${owner.session.access_token}` },
        payload: {
          settings: { packages: ["villager-news", "Villager-News", "bad id!"] },
        },
      });
      assert.equal(addPkgRes.statusCode, 200);
      const addPkgBody = addPkgRes.json() as {
        world: { settings: { gamemode?: string; pvp?: boolean; packages?: string[] } };
      };
      assert.equal(addPkgBody.world.settings.gamemode, "Survival");
      assert.equal(addPkgBody.world.settings.pvp, true);
      assert.deepEqual(addPkgBody.world.settings.packages, ["villager-news"]);

      // Member CANNOT change packages either (403)
      const memberPkgRes = await app.inject({
        method: "PATCH",
        url: `/cloud-worlds/${worldId}`,
        headers: { authorization: `Bearer ${member.session.access_token}` },
        payload: { settings: { packages: [] } },
      });
      assert.equal(memberPkgRes.statusCode, 403);

      // Owner can remove world packages cleanly
      const removePkgRes = await app.inject({
        method: "PATCH",
        url: `/cloud-worlds/${worldId}`,
        headers: { authorization: `Bearer ${owner.session.access_token}` },
        payload: { settings: { packages: [] } },
      });
      assert.equal(removePkgRes.statusCode, 200);
      const removePkgBody = removePkgRes.json() as {
        world: { settings: { gamemode?: string; packages?: string[] } };
      };
      assert.equal(removePkgBody.world.settings.gamemode, "Survival");
      assert.deepEqual(removePkgBody.world.settings.packages, []);
    } finally {
      await app.close();
    }
  });

  it("creates singleplayer worlds and enforces one-time guest tunnel invites", async () => {
    const { app } = createTestApp();
    try {
      const regHost = await app.inject({
        method: "POST",
        url: "/auth/register",
        payload: {
          username: "HostPlayer",
          email: "host@fpixel.test",
          password: "StrongPassword123!",
          device_id: "dev-host",
          os: "macos",
        },
      });
      const regGuest = await app.inject({
        method: "POST",
        url: "/auth/register",
        payload: {
          username: "GuestPlayer",
          email: "guest@fpixel.test",
          password: "StrongPassword123!",
          device_id: "dev-guest",
          os: "windows",
        },
      });
      const host = regHost.json() as { account: { fpixel_uuid: string }; session: { access_token: string } };
      const guest = regGuest.json() as { account: { fpixel_uuid: string }; session: { access_token: string } };

      // Create Singleplayer world with seed and settings
      const createRes = await app.inject({
        method: "POST",
        url: "/cloud-worlds",
        headers: { authorization: `Bearer ${host.session.access_token}` },
        payload: {
          name: "My Solo World",
          template_id: "survival_base",
          world_kind: "singleplayer",
          seed: "67676969",
          settings: { gamemode: "Survival", difficulty: "Hard", pvp: false },
        },
      });
      assert.equal(createRes.statusCode, 201);
      const created = (createRes.json() as {
        world: {
          world_id: string;
          world_kind: string;
          world_seed: string | null;
          settings: { difficulty?: string; pvp?: boolean } | null;
          name: string;
        };
      }).world;
      assert.equal(created.world_kind, "singleplayer");
      assert.equal(created.world_seed, "67676969");
      assert.equal(created.settings?.difficulty, "Hard");
      assert.equal(created.settings?.pvp, false);
      assert.equal(created.name, "My Solo World");

      // Plugins endpoint returns empty list when no plugins installed / engine disabled in test
      const pluginsRes = await app.inject({
        method: "GET",
        url: `/cloud-worlds/${created.world_id}/plugins`,
        headers: { authorization: `Bearer ${host.session.access_token}` },
      });
      assert.equal(pluginsRes.statusCode, 200);
      assert.deepEqual(pluginsRes.json(), { plugins: [] });

      // Filter by ?kind=singleplayer
      const listSingle = await app.inject({
        method: "GET",
        url: "/cloud-worlds?kind=singleplayer",
        headers: { authorization: `Bearer ${host.session.access_token}` },
      });
      assert.equal(listSingle.statusCode, 200);
      assert.equal((listSingle.json() as { worlds: unknown[] }).worlds.length, 1);

      // Guest cannot invite themselves / non-owner gets 403
      const nonOwnerInv = await app.inject({
        method: "POST",
        url: `/cloud-worlds/${created.world_id}/guest-invite`,
        headers: { authorization: `Bearer ${guest.session.access_token}` },
        payload: { identifier: "HostPlayer" },
      });
      assert.equal(nonOwnerInv.statusCode, 403);

      // Host sends 1x Guest tunnel invite
      const invRes = await app.inject({
        method: "POST",
        url: `/cloud-worlds/${created.world_id}/guest-invite`,
        headers: { authorization: `Bearer ${host.session.access_token}` },
        payload: { identifier: "GuestPlayer" },
      });
      assert.equal(invRes.statusCode, 201);
      const invite = (invRes.json() as { invite: { invite_id: string; status: string; world_name: string } }).invite;
      assert.equal(invite.status, "pending");
      assert.equal(invite.world_name, "My Solo World");

      // Guest sees incoming invite
      const guestList = await app.inject({
        method: "GET",
        url: "/guest-invites",
        headers: { authorization: `Bearer ${guest.session.access_token}` },
      });
      assert.equal(guestList.statusCode, 200);
      assert.equal((guestList.json() as { incoming: unknown[]; outgoing: unknown[] }).incoming.length, 1);

      // First join consumes the invite
      const firstJoin = await app.inject({
        method: "POST",
        url: `/guest-invites/${invite.invite_id}/join`,
        headers: { authorization: `Bearer ${guest.session.access_token}` },
      });
      assert.equal(firstJoin.statusCode, 200);
      assert.equal((firstJoin.json() as { tunnel_consumed: boolean }).tunnel_consumed, true);

      // Second join is rejected (strictly 1-time use -> 410)
      const secondJoin = await app.inject({
        method: "POST",
        url: `/guest-invites/${invite.invite_id}/join`,
        headers: { authorization: `Bearer ${guest.session.access_token}` },
      });
      assert.equal(secondJoin.statusCode, 410);
      assert.equal((secondJoin.json() as { error: string }).error, "INVITE_ALREADY_USED");

      // Host sends another invite and revokes it
      const inv2Res = await app.inject({
        method: "POST",
        url: `/cloud-worlds/${created.world_id}/guest-invite`,
        headers: { authorization: `Bearer ${host.session.access_token}` },
        payload: { friend_uuid: guest.account.fpixel_uuid },
      });
      assert.equal(inv2Res.statusCode, 201);
      const invite2Id = (inv2Res.json() as { invite: { invite_id: string } }).invite.invite_id;

      const revokeRes = await app.inject({
        method: "POST",
        url: `/guest-invites/${invite2Id}/revoke`,
        headers: { authorization: `Bearer ${host.session.access_token}` },
      });
      assert.equal(revokeRes.statusCode, 200);
      assert.equal((revokeRes.json() as { status: string }).status, "revoked");
    } finally {
      await app.close();
    }
  });
});
