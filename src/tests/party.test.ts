import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createTestApp } from "./helpers.js";

describe("party system API", () => {
  it("requires authentication on GET /party", async () => {
    const { app } = createTestApp();
    try {
      const res = await app.inject({ method: "GET", url: "/party" });
      assert.equal(res.statusCode, 401);
    } finally {
      await app.close();
    }
  });

  it("supports invite -> accept -> kick -> leave/disband lifecycle", async () => {
    const { app } = createTestApp();
    try {
      const regA = await app.inject({
        method: "POST",
        url: "/auth/register",
        payload: {
          username: "PartyLeader",
          email: "leader@fpixel.test",
          password: "StrongPassword123!",
          device_id: "dev-p1",
          os: "macos",
        },
      });
      const regB = await app.inject({
        method: "POST",
        url: "/auth/register",
        payload: {
          username: "PartyGuest",
          email: "guest@fpixel.test",
          password: "StrongPassword123!",
          device_id: "dev-p2",
          os: "windows",
        },
      });
      assert.equal(regA.statusCode, 201);
      assert.equal(regB.statusCode, 201);

      const userA = regA.json() as {
        account: { fpixel_uuid: string };
        session: { access_token: string };
      };
      const userB = regB.json() as {
        account: { fpixel_uuid: string };
        session: { access_token: string };
      };

      const headersA = { authorization: `Bearer ${userA.session.access_token}` };
      const headersB = { authorization: `Bearer ${userB.session.access_token}` };

      // Empty initial state
      const emptyRes = await app.inject({ method: "GET", url: "/party", headers: headersA });
      assert.equal(emptyRes.statusCode, 200);
      assert.equal(emptyRes.json().party, null);
      assert.deepEqual(emptyRes.json().incoming_invites, []);

      // Inviting an offline player is rejected
      const offlineInvRes = await app.inject({
        method: "POST",
        url: "/party/invite",
        headers: headersA,
        payload: { target_uuid: userB.account.fpixel_uuid },
      });
      assert.equal(offlineInvRes.statusCode, 409);
      assert.equal(offlineInvRes.json().error, "PLAYER_OFFLINE");

      // B comes online
      const onlineRes = await app.inject({
        method: "POST",
        url: "/me/presence",
        headers: headersB,
        payload: { status: "online", activity_kind: "launcher" },
      });
      assert.equal(onlineRes.statusCode, 200);

      // Invite B creates a party led by A
      const invRes = await app.inject({
        method: "POST",
        url: "/party/invite",
        headers: headersA,
        payload: { target_uuid: userB.account.fpixel_uuid },
      });
      assert.equal(invRes.statusCode, 201);
      const createdParty = invRes.json().party as {
        party_id: string;
        leader_uuid: string;
        members: Array<{ fpixel_uuid: string }>;
        pending_invites: Array<{ fpixel_uuid: string }>;
      };
      assert.equal(createdParty.leader_uuid, userA.account.fpixel_uuid);
      assert.equal(createdParty.members.length, 1);
      assert.equal(createdParty.pending_invites.length, 1);

      // B sees incoming invite
      const bPartyRes = await app.inject({ method: "GET", url: "/party", headers: headersB });
      assert.equal(bPartyRes.statusCode, 200);
      assert.equal(bPartyRes.json().incoming_invites.length, 1);
      assert.equal(bPartyRes.json().incoming_invites[0].party_id, createdParty.party_id);

      // B accepts invite
      const accRes = await app.inject({
        method: "POST",
        url: `/party/invites/${createdParty.party_id}/accept`,
        headers: headersB,
      });
      assert.equal(accRes.statusCode, 200);
      assert.equal(accRes.json().party.members.length, 2);
      assert.equal(accRes.json().party.pending_invites.length, 0);

      // Leader kicks B
      const kickRes = await app.inject({
        method: "POST",
        url: "/party/kick",
        headers: headersA,
        payload: { target_uuid: userB.account.fpixel_uuid },
      });
      assert.equal(kickRes.statusCode, 200);
      assert.equal(kickRes.json().party.members.length, 1);

      // Leader leaves -> disbands party
      const leaveRes = await app.inject({
        method: "POST",
        url: "/party/leave",
        headers: headersA,
      });
      assert.equal(leaveRes.statusCode, 200);
      assert.equal(leaveRes.json().party, null);

      const afterRes = await app.inject({ method: "GET", url: "/party", headers: headersA });
      assert.equal(afterRes.statusCode, 200);
      assert.equal(afterRes.json().party, null);
    } finally {
      await app.close();
    }
  });
});
