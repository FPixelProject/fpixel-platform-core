import assert from "node:assert/strict";
import test from "node:test";
import { verifyYggdrasilSignature } from "../security/yggdrasil-keys.js";
import { createTestApp } from "./helpers.js";

test("Yggdrasil metadata, authserver lifecycle, session join/hasJoined, and signed profile", async () => {
  const { app } = createTestApp();

  // Register account first
  const regRes = await app.inject({
    method: "POST",
    url: "/auth/register",
    payload: {
      username: "YggUser",
      email: "ygg@fpixel.net",
      password: "YggPassword123!",
    },
  });
  assert.equal(regRes.statusCode, 201);

  // 1. Metadata root
  const metaRes = await app.inject({ method: "GET", url: "/" });
  assert.equal(metaRes.statusCode, 200);
  assert.equal(metaRes.headers["x-authlib-injector-api-location"], "/");
  const meta = metaRes.json();
  assert.ok(meta.signaturePublickey.includes("BEGIN PUBLIC KEY"));

  // 2. Authenticate
  const authRes = await app.inject({
    method: "POST",
    url: "/authserver/authenticate",
    payload: {
      username: "YggUser",
      password: "YggPassword123!",
      clientToken: "client-abc",
      requestUser: true,
    },
  });
  assert.equal(authRes.statusCode, 200);
  const authBody = authRes.json();
  assert.equal(authBody.clientToken, "client-abc");
  assert.equal(authBody.selectedProfile.name, "YggUser");
  assert.ok(authBody.user);

  // 3. Validate
  const valRes = await app.inject({
    method: "POST",
    url: "/authserver/validate",
    payload: {
      accessToken: authBody.accessToken,
      clientToken: "client-abc",
    },
  });
  assert.equal(valRes.statusCode, 204);

  // 4. Refresh
  const refRes = await app.inject({
    method: "POST",
    url: "/authserver/refresh",
    payload: {
      accessToken: authBody.accessToken,
      clientToken: "client-abc",
    },
  });
  assert.equal(refRes.statusCode, 200);
  const refBody = refRes.json();
  assert.notEqual(refBody.accessToken, authBody.accessToken);

  // Old token is now invalid
  const oldVal = await app.inject({
    method: "POST",
    url: "/authserver/validate",
    payload: { accessToken: authBody.accessToken },
  });
  assert.equal(oldVal.statusCode, 403);

  // 5. Join + hasJoined (single-use)
  const joinRes = await app.inject({
    method: "POST",
    url: "/sessionserver/session/minecraft/join",
    payload: {
      accessToken: refBody.accessToken,
      selectedProfile: refBody.selectedProfile.id,
      serverId: "server-hash-123",
    },
  });
  assert.equal(joinRes.statusCode, 204);

  const hasJoinedRes = await app.inject({
    method: "GET",
    url: "/sessionserver/session/minecraft/hasJoined?username=YggUser&serverId=server-hash-123",
  });
  assert.equal(hasJoinedRes.statusCode, 200);
  const joinedProfile = hasJoinedRes.json();
  assert.equal(joinedProfile.id, refBody.selectedProfile.id);
  const texProp = joinedProfile.properties[0];
  assert.equal(texProp.name, "textures");
  assert.equal(
    verifyYggdrasilSignature(texProp.value, texProp.signature, meta.signaturePublickey),
    true,
  );

  // Replay hasJoined returns 204
  const replayJoined = await app.inject({
    method: "GET",
    url: "/sessionserver/session/minecraft/hasJoined?username=YggUser&serverId=server-hash-123",
  });
  assert.equal(replayJoined.statusCode, 204);

  // 6. Profile unsigned vs signed
  const unsignedProf = await app.inject({
    method: "GET",
    url: `/sessionserver/session/minecraft/profile/${refBody.selectedProfile.id}`,
  });
  assert.equal(unsignedProf.statusCode, 200);
  assert.equal(unsignedProf.json().properties[0].signature, undefined);

  const signedProf = await app.inject({
    method: "GET",
    url: `/sessionserver/session/minecraft/profile/${refBody.selectedProfile.id}?unsigned=false`,
  });
  assert.equal(signedProf.statusCode, 200);
  assert.ok(signedProf.json().properties[0].signature);

  // 7. Invalidate
  const invRes = await app.inject({
    method: "POST",
    url: "/authserver/invalidate",
    payload: { accessToken: refBody.accessToken, clientToken: "client-abc" },
  });
  assert.equal(invRes.statusCode, 204);

  const afterInv = await app.inject({
    method: "POST",
    url: "/authserver/validate",
    payload: { accessToken: refBody.accessToken },
  });
  assert.equal(afterInv.statusCode, 403);

  await app.close();
});

test("Yggdrasil join/hasJoined accepts valid FPixel JWT access tokens and rejects forged tokens", async () => {
  const { app } = await createTestApp();

  const regRes = await app.inject({
    method: "POST",
    url: "/auth/register",
    payload: {
      username: "JwtYggUser",
      email: "jwtygg@example.com",
      password: "StrongPassword123!",
      device_id: "device-jwt-1",
      os: "macos",
    },
  });
  assert.equal(regRes.statusCode, 201);
  const regBody = regRes.json();
  const compactUuid = regBody.account.fpixel_uuid.replace(/-/g, "").toLowerCase();

  // Forged token must be rejected
  const forgedJoin = await app.inject({
    method: "POST",
    url: "/sessionserver/session/minecraft/join",
    payload: {
      accessToken: "forged.jwt.token",
      selectedProfile: compactUuid,
      serverId: "server-hash-jwt-bad",
    },
  });
  assert.equal(forgedJoin.statusCode, 403);

  // Genuine FPixel JWT must succeed
  const okJoin = await app.inject({
    method: "POST",
    url: "/sessionserver/session/minecraft/join",
    payload: {
      accessToken: regBody.session.access_token,
      selectedProfile: compactUuid,
      serverId: "server-hash-jwt-ok",
    },
  });
  assert.equal(okJoin.statusCode, 204);

  const hasJoined = await app.inject({
    method: "GET",
    url: "/sessionserver/session/minecraft/hasJoined?username=JwtYggUser&serverId=server-hash-jwt-ok",
  });
  assert.equal(hasJoined.statusCode, 200);
  assert.equal(hasJoined.json().id, compactUuid);
  assert.equal(hasJoined.json().name, "JwtYggUser");

  await app.close();
});
