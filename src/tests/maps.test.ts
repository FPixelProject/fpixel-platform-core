import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createTestApp } from "./helpers.js";

function initTempGitRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fpixel-maps-repo-"));
  fs.mkdirSync(path.join(dir, "maps"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "registry.json"),
    JSON.stringify({ schema_version: "1.0.0", updated_at: new Date().toISOString(), maps: {} }, null, 2),
  );
  execFileSync("git", ["init", "-b", "main"], { cwd: dir });
  execFileSync("git", ["add", "-A"], { cwd: dir });
  execFileSync(
    "git",
    ["-c", "user.name=Test", "-c", "user.email=test@fpixel.local", "commit", "-m", "init"],
    { cwd: dir },
  );
  return dir;
}

describe("minigame maps API (3-stage lifecycle)", () => {
  it("requires authentication on GET /maps", async () => {
    const { app } = createTestApp();
    try {
      const res = await app.inject({ method: "GET", url: "/maps" });
      assert.equal(res.statusCode, 401);
    } finally {
      await app.close();
    }
  });

  it("isolates maps by owner, provisions singleplayer build world, packages to git, and supports live updates via secondary_map_id", async () => {
    const repoDir = initTempGitRepo();
    const worldsDir = fs.mkdtempSync(path.join(os.tmpdir(), "fpixel-worlds-"));
    const { app, db, config } = createTestApp({
      playerMaps: {
        repoDir,
        cloudWorldsDir: worldsDir,
        autoPush: false,
      },
    });
    const internalKey = config.internalV2.apiKey!;

    try {
      const regA = await app.inject({
        method: "POST",
        url: "/auth/register",
        payload: {
          username: "BuilderA",
          email: "a@fpixel.test",
          password: "StrongPassword123!",
          device_id: "dev-a",
          os: "macos",
        },
      });
      const regB = await app.inject({
        method: "POST",
        url: "/auth/register",
        payload: {
          username: "BuilderB",
          email: "b@fpixel.test",
          password: "StrongPassword123!",
          device_id: "dev-b",
          os: "windows",
        },
      });
      assert.equal(regA.statusCode, 201);
      assert.equal(regB.statusCode, 201);

      const tokenA = (regA.json() as { session: { access_token: string } }).session.access_token;
      const tokenB = (regB.json() as { session: { access_token: string } }).session.access_token;

      // Stage 1: create map -> assigns map_id + singleplayer build_world_id in stage 'building'
      const createBedwars = await app.inject({
        method: "POST",
        url: "/maps",
        headers: { authorization: `Bearer ${tokenA}` },
        payload: { name: "Sky Island", gamemode: "Bedwars", min_players: 2, max_players: 8 },
      });
      assert.equal(createBedwars.statusCode, 201);
      const mapA = (createBedwars.json() as {
        map: { map_id: string; build_world_id: string; status: string; stage: string; live_version: number };
      }).map;
      assert.equal(mapA.status, "draft");
      assert.equal(mapA.stage, "building");
      assert.equal(mapA.live_version, 0);
      assert.ok(mapA.build_world_id);
      assert.ok(
        db.cloudWorlds.some(
          (w) => w.world_id === mapA.build_world_id && w.world_kind === "singleplayer",
        ),
      );

      // Seed a dummy world file so packaging archives real content
      const buildDir = path.join(worldsDir, mapA.build_world_id);
      fs.mkdirSync(buildDir, { recursive: true });
      fs.writeFileSync(path.join(buildDir, "level.dat"), "v1-data");

      const createSumo = await app.inject({
        method: "POST",
        url: "/maps",
        headers: { authorization: `Bearer ${tokenA}` },
        payload: { name: "Bamboo Ring", gamemode: "Sumo", min_players: 2, max_players: 2 },
      });
      assert.equal(createSumo.statusCode, 201);

      // User B cannot see User A's maps
      const listB = await app.inject({
        method: "GET",
        url: "/maps",
        headers: { authorization: `Bearer ${tokenB}` },
      });
      assert.equal((listB.json() as { maps: unknown[] }).maps.length, 0);

      // User A sees both maps, or only Bedwars when filtered
      const listABedwars = await app.inject({
        method: "GET",
        url: "/maps?gamemode=Bedwars",
        headers: { authorization: `Bearer ${tokenA}` },
      });
      const bedwarsMaps = (listABedwars.json() as { maps: Array<{ name: string }> }).maps;
      assert.equal(bedwarsMaps.length, 1);
      assert.equal(bedwarsMaps[0].name, "Sky Island");

      // User B cannot start or submit User A's map
      assert.equal(
        (
          await app.inject({
            method: "POST",
            url: `/maps/${mapA.map_id}/start`,
            headers: { authorization: `Bearer ${tokenB}` },
          })
        ).statusCode,
        403,
      );
      assert.equal(
        (
          await app.inject({
            method: "POST",
            url: `/maps/${mapA.map_id}/submit-review`,
            headers: { authorization: `Bearer ${tokenB}` },
          })
        ).statusCode,
        403,
      );

      // User A can start build session
      const startRes = await app.inject({
        method: "POST",
        url: `/maps/${mapA.map_id}/start`,
        headers: { authorization: `Bearer ${tokenA}` },
      });
      assert.equal(startRes.statusCode, 200);
      assert.equal((startRes.json() as { build_world_id: string }).build_world_id, mapA.build_world_id);

      // Stage 2: initial submit -> packages to maps/<id>/pending/ and commits to git repo
      const submit1 = await app.inject({
        method: "POST",
        url: `/maps/${mapA.map_id}/submit-review`,
        headers: { authorization: `Bearer ${tokenA}` },
      });
      assert.equal(submit1.statusCode, 200);
      const submittedMap = (submit1.json() as {
        map: { status: string; stage: string; secondary_map_id: string | null };
        publish: { committed: boolean; packagePath: string };
      }).map;
      assert.equal(submittedMap.status, "in_review");
      assert.equal(submittedMap.stage, "submitted");
      assert.equal(submittedMap.secondary_map_id, null);
      assert.equal(
        fs.existsSync(path.join(repoDir, "maps", mapA.map_id, "pending", "package.tar.gz")),
        true,
      );

      // Stage 3: moderator approves initial submission -> live v1
      const approve1 = await app.inject({
        method: "POST",
        url: `/internal/maps/${mapA.map_id}/approve`,
        headers: { "x-internal-api-key": internalKey },
      });
      assert.equal(approve1.statusCode, 200);
      const liveV1 = (approve1.json() as {
        map: { stage: string; status: string; live_version: number; secondary_map_id: string | null };
      }).map;
      assert.equal(liveV1.stage, "live");
      assert.equal(liveV1.status, "approved");
      assert.equal(liveV1.live_version, 1);
      assert.equal(liveV1.secondary_map_id, null);
      assert.equal(
        fs.existsSync(path.join(repoDir, "maps", mapA.map_id, "live", "package.tar.gz")),
        true,
      );
      assert.equal(
        fs.existsSync(path.join(repoDir, "maps", mapA.map_id, "pending")),
        false,
      );

      // Update live map -> assigns temporary secondary_map_id while live v1 remains active
      fs.writeFileSync(path.join(buildDir, "level.dat"), "v2-updated-data");
      const submitUpdate = await app.inject({
        method: "POST",
        url: `/maps/${mapA.map_id}/submit-review`,
        headers: { authorization: `Bearer ${tokenA}` },
      });
      assert.equal(submitUpdate.statusCode, 200);
      const updatingMap = (submitUpdate.json() as {
        map: {
          stage: string;
          status: string;
          live_version: number;
          secondary_map_id: string | null;
          secondary_status: string | null;
        };
      }).map;
      assert.equal(updatingMap.stage, "live");
      assert.equal(updatingMap.status, "approved");
      assert.equal(updatingMap.live_version, 1);
      assert.ok(updatingMap.secondary_map_id);
      assert.equal(updatingMap.secondary_status, "in_review");
      const secId = updatingMap.secondary_map_id!;
      assert.equal(
        fs.existsSync(path.join(repoDir, "maps", mapA.map_id, "revisions", secId, "package.tar.gz")),
        true,
      );
      assert.equal(
        fs.existsSync(path.join(repoDir, "maps", mapA.map_id, "live", "package.tar.gz")),
        true,
      );

      // Duplicate update while one is in review -> 409
      const dupUpdate = await app.inject({
        method: "POST",
        url: `/maps/${mapA.map_id}/submit-review`,
        headers: { authorization: `Bearer ${tokenA}` },
      });
      assert.equal(dupUpdate.statusCode, 409);

      // Approve update -> promotes to live v2, removes secondary_map_id and revision dir
      const approve2 = await app.inject({
        method: "POST",
        url: `/internal/maps/${mapA.map_id}/approve`,
        headers: { "x-internal-api-key": internalKey },
      });
      assert.equal(approve2.statusCode, 200);
      const body2 = approve2.json() as {
        promoted_from_secondary_id: string;
        map: { stage: string; live_version: number; secondary_map_id: string | null };
      };
      assert.equal(body2.promoted_from_secondary_id, secId);
      assert.equal(body2.map.stage, "live");
      assert.equal(body2.map.live_version, 2);
      assert.equal(body2.map.secondary_map_id, null);
      assert.equal(
        fs.existsSync(path.join(repoDir, "maps", mapA.map_id, "revisions")),
        false,
      );

      const registry = JSON.parse(fs.readFileSync(path.join(repoDir, "registry.json"), "utf8")) as {
        maps: Record<string, { live?: { version: number }; pending_revision?: unknown }>;
      };
      assert.equal(registry.maps[mapA.map_id].live?.version, 2);
      assert.equal(registry.maps[mapA.map_id].pending_revision, undefined);
    } finally {
      await app.close();
      fs.rmSync(repoDir, { recursive: true, force: true });
      fs.rmSync(worldsDir, { recursive: true, force: true });
    }
  });
});
