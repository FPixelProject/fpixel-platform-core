import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sanitizeActivityLabel } from "../modules/presence/presence.service.js";
import { createTestApp } from "./helpers.js";

describe("presence system API", () => {
  it("sanitizes internal minigame map codes into clean player-facing names", () => {
    assert.equal(sanitizeActivityLabel("minigame", "bw-map-19494993"), "Bedwars");
    assert.equal(sanitizeActivityLabel("minigame", "tnt-arena-01"), "TNTRun");
    assert.equal(sanitizeActivityLabel("minigame", "sumo-duel-44"), "Sumo");
    assert.equal(sanitizeActivityLabel("minigame", "mm-hotel-99"), "MurderMystery");
    assert.equal(sanitizeActivityLabel("minigame", "ph-village-12"), "PropHunt");
    assert.equal(sanitizeActivityLabel("launcher", ""), "In Launcher");
    assert.equal(sanitizeActivityLabel("realm", "Survival V2"), "Survival V2");
  });

  it("exposes live friend presence on GET /friends and clears on DELETE /me/presence", async () => {
    const { app } = createTestApp();
    try {
      const regA = await app.inject({
        method: "POST",
        url: "/auth/register",
        payload: {
          username: "PresenceA",
          email: "pa@fpixel.test",
          password: "StrongPassword123!",
          device_id: "dev-pa",
          os: "macos",
        },
      });
      const regB = await app.inject({
        method: "POST",
        url: "/auth/register",
        payload: {
          username: "PresenceB",
          email: "pb@fpixel.test",
          password: "StrongPassword123!",
          device_id: "dev-pb",
          os: "windows",
        },
      });
      assert.equal(regA.statusCode, 201);
      assert.equal(regB.statusCode, 201);

      const userA = regA.json() as { session: { access_token: string } };
      const userB = regB.json() as { session: { access_token: string } };
      const hA = { authorization: `Bearer ${userA.session.access_token}` };
      const hB = { authorization: `Bearer ${userB.session.access_token}` };

      // Make A & B friends
      const reqRes = await app.inject({
        method: "POST",
        url: "/friends/request",
        headers: hA,
        payload: { identifier: "PresenceB" },
      });
      const requestId = (reqRes.json() as { request: { id: string } }).request.id;
      await app.inject({
        method: "POST",
        url: `/friends/${requestId}/accept`,
        headers: hB,
      });

      // Initially B is offline
      const before = await app.inject({ method: "GET", url: "/friends", headers: hA });
      assert.equal(before.json().friends[0].presence.online, false);
      assert.equal(before.json().friends[0].presence.status, "offline");

      // B enters a Bedwars match with internal map ID
      const setRes = await app.inject({
        method: "POST",
        url: "/me/presence",
        headers: hB,
        payload: {
          status: "in_game",
          activity_kind: "minigame",
          activity_label: "bw-map-19494993",
        },
      });
      assert.equal(setRes.statusCode, 200);
      assert.equal(setRes.json().presence.activity_label, "Bedwars");

      // A sees B playing Bedwars (NOT bw-map-19494993)
      const during = await app.inject({ method: "GET", url: "/friends", headers: hA });
      assert.equal(during.json().friends[0].presence.online, true);
      assert.equal(during.json().friends[0].presence.status, "in_game");
      assert.equal(during.json().friends[0].presence.activity_label, "Bedwars");

      // B logs out -> offline
      await app.inject({ method: "DELETE", url: "/me/presence", headers: hB });
      const after = await app.inject({ method: "GET", url: "/friends", headers: hA });
      assert.equal(after.json().friends[0].presence.online, false);
      assert.equal(after.json().friends[0].presence.status, "offline");
    } finally {
      await app.close();
    }
  });
});
