import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createTestApp } from "./helpers.js";

describe("minigame maps API", () => {
  it("requires authentication on GET /maps", async () => {
    const { app } = createTestApp();
    try {
      const res = await app.inject({ method: "GET", url: "/maps" });
      assert.equal(res.statusCode, 401);
    } finally {
      await app.close();
    }
  });

  it("isolates maps by owner, filters by gamemode, starts, and submits for review", async () => {
    const { app } = createTestApp();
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

      const createBedwars = await app.inject({
        method: "POST",
        url: "/maps",
        headers: { authorization: `Bearer ${tokenA}` },
        payload: { name: "Sky Island", gamemode: "Bedwars", min_players: 2, max_players: 8 },
      });
      assert.equal(createBedwars.statusCode, 201);
      const mapA = (createBedwars.json() as { map: { map_id: string; status: string } }).map;
      assert.equal(mapA.status, "draft");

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
      assert.equal(listB.statusCode, 200);
      assert.equal((listB.json() as { maps: unknown[] }).maps.length, 0);

      // User A sees both maps, or only Bedwars when filtered
      const listAAll = await app.inject({
        method: "GET",
        url: "/maps",
        headers: { authorization: `Bearer ${tokenA}` },
      });
      assert.equal((listAAll.json() as { maps: unknown[] }).maps.length, 2);

      const listABedwars = await app.inject({
        method: "GET",
        url: "/maps?gamemode=Bedwars",
        headers: { authorization: `Bearer ${tokenA}` },
      });
      const bedwarsMaps = (listABedwars.json() as { maps: Array<{ name: string }> }).maps;
      assert.equal(bedwarsMaps.length, 1);
      assert.equal(bedwarsMaps[0].name, "Sky Island");

      // User B cannot start or submit User A's map
      const forbiddenStart = await app.inject({
        method: "POST",
        url: `/maps/${mapA.map_id}/start`,
        headers: { authorization: `Bearer ${tokenB}` },
      });
      assert.equal(forbiddenStart.statusCode, 403);

      const forbiddenReview = await app.inject({
        method: "POST",
        url: `/maps/${mapA.map_id}/submit-review`,
        headers: { authorization: `Bearer ${tokenB}` },
      });
      assert.equal(forbiddenReview.statusCode, 403);

      // User A can start and submit for review
      const startRes = await app.inject({
        method: "POST",
        url: `/maps/${mapA.map_id}/start`,
        headers: { authorization: `Bearer ${tokenA}` },
      });
      assert.equal(startRes.statusCode, 200);
      assert.equal((startRes.json() as { session_status: string }).session_status, "ready");

      const reviewRes = await app.inject({
        method: "POST",
        url: `/maps/${mapA.map_id}/submit-review`,
        headers: { authorization: `Bearer ${tokenA}` },
      });
      assert.equal(reviewRes.statusCode, 200);
      assert.equal((reviewRes.json() as { map: { status: string } }).map.status, "in_review");
    } finally {
      await app.close();
    }
  });
});
