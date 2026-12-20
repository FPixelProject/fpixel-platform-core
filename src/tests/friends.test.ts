import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createTestApp } from "./helpers.js";

describe("friends system API", () => {
  it("requires authentication on GET /friends", async () => {
    const { app } = createTestApp();
    try {
      const res = await app.inject({ method: "GET", url: "/friends" });
      assert.equal(res.statusCode, 401);
    } finally {
      await app.close();
    }
  });

  it("supports request -> pending -> decline/cancel -> accept -> remove lifecycle", async () => {
    const { app } = createTestApp();
    try {
      const regA = await app.inject({
        method: "POST",
        url: "/auth/register",
        payload: {
          username: "PlayerOne",
          email: "one@fpixel.test",
          password: "StrongPassword123!",
          device_id: "dev-1",
          os: "macos",
        },
      });
      const regB = await app.inject({
        method: "POST",
        url: "/auth/register",
        payload: {
          username: "PlayerTwo",
          email: "two@fpixel.test",
          password: "StrongPassword123!",
          device_id: "dev-2",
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

      // Self-request is rejected
      const selfRes = await app.inject({
        method: "POST",
        url: "/friends/request",
        headers: headersA,
        payload: { identifier: "PlayerOne" },
      });
      assert.equal(selfRes.statusCode, 400);

      // Send friend request A -> B
      const reqRes = await app.inject({
        method: "POST",
        url: "/friends/request",
        headers: headersA,
        payload: { identifier: "PlayerTwo" },
      });
      assert.equal(reqRes.statusCode, 201);
      const reqBody = reqRes.json() as { request: { id: string; status: string }; accepted: boolean };
      assert.equal(reqBody.request.status, "pending");
      assert.equal(reqBody.accepted, false);
      const requestId = reqBody.request.id;

      // Sender cannot accept own request
      const selfAccept = await app.inject({
        method: "POST",
        url: `/friends/${requestId}/accept`,
        headers: headersA,
      });
      assert.equal(selfAccept.statusCode, 403);

      // A sees outgoing, B sees incoming; neither is in friends yet
      const listA1 = (
        await app.inject({ method: "GET", url: "/friends", headers: headersA })
      ).json() as { friends: unknown[]; incoming: unknown[]; outgoing: Array<{ id: string }> };
      const listB1 = (
        await app.inject({ method: "GET", url: "/friends", headers: headersB })
      ).json() as { friends: unknown[]; incoming: Array<{ id: string; username: string }>; outgoing: unknown[] };

      assert.equal(listA1.friends.length, 0);
      assert.equal(listA1.outgoing.length, 1);
      assert.equal(listB1.friends.length, 0);
      assert.equal(listB1.incoming.length, 1);
      assert.equal(listB1.incoming[0].username, "PlayerOne");

      // Duplicate request returns 409
      const dupRes = await app.inject({
        method: "POST",
        url: "/friends/request",
        headers: headersA,
        payload: { identifier: "PlayerTwo" },
      });
      assert.equal(dupRes.statusCode, 409);

      // B declines, then A sends again and B accepts
      const decRes = await app.inject({
        method: "POST",
        url: `/friends/${requestId}/decline`,
        headers: headersB,
      });
      assert.equal(decRes.statusCode, 200);

      const reqRes2 = await app.inject({
        method: "POST",
        url: "/friends/request",
        headers: headersA,
        payload: { identifier: userB.account.fpixel_uuid },
      });
      assert.equal(reqRes2.statusCode, 201);
      const requestId2 = (reqRes2.json() as { request: { id: string } }).request.id;

      const acceptRes = await app.inject({
        method: "POST",
        url: `/friends/${requestId2}/accept`,
        headers: headersB,
      });
      assert.equal(acceptRes.statusCode, 200);

      const listA2 = (
        await app.inject({ method: "GET", url: "/friends", headers: headersA })
      ).json() as { friends: Array<{ fpixel_uuid: string; username: string }>; incoming: unknown[]; outgoing: unknown[] };
      const listB2 = (
        await app.inject({ method: "GET", url: "/friends", headers: headersB })
      ).json() as { friends: Array<{ fpixel_uuid: string; username: string }>; incoming: unknown[]; outgoing: unknown[] };

      assert.equal(listA2.friends.length, 1);
      assert.equal(listA2.friends[0].username, "PlayerTwo");
      assert.equal(listA2.outgoing.length, 0);
      assert.equal(listB2.friends.length, 1);
      assert.equal(listB2.friends[0].username, "PlayerOne");
      assert.equal(listB2.incoming.length, 0);

      // Remove friend
      const delRes = await app.inject({
        method: "DELETE",
        url: `/friends/${userB.account.fpixel_uuid}`,
        headers: headersA,
      });
      assert.equal(delRes.statusCode, 200);

      const listA3 = (
        await app.inject({ method: "GET", url: "/friends", headers: headersA })
      ).json() as { friends: unknown[] };
      const listB3 = (
        await app.inject({ method: "GET", url: "/friends", headers: headersB })
      ).json() as { friends: unknown[] };
      assert.equal(listA3.friends.length, 0);
      assert.equal(listB3.friends.length, 0);
    } finally {
      await app.close();
    }
  });
});
