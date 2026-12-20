import assert from "node:assert/strict";
import test from "node:test";
import { buildMinimalValidPng } from "../modules/skins/png-validator.js";
import { verifyYggdrasilSignature } from "../security/yggdrasil-keys.js";
import { createTestApp } from "./helpers.js";

test("PUT /me/skin validates 64x64 PNGs, serves textures, and signs Yggdrasil SKIN(slim)+CAPE", async () => {
  const { app } = createTestApp();

  // Unauthenticated -> 401
  const unauthGet = await app.inject({
    method: "GET",
    url: "/me/skin",
  });
  assert.equal(unauthGet.statusCode, 401);

  const unauth = await app.inject({
    method: "PUT",
    url: "/me/skin",
    payload: {},
  });
  assert.equal(unauth.statusCode, 401);

  // Register account
  const regRes = await app.inject({
    method: "POST",
    url: "/auth/register",
    payload: {
      username: "SkinTester",
      email: "skins@fpixel.net",
      password: "SkinPassword123!",
    },
  });
  assert.equal(regRes.statusCode, 201);
  const { account, session } = regRes.json();
  const authHeader = { authorization: `Bearer ${session.access_token}` };

  // Default GET /me/skin before any upload
  const initialGet = await app.inject({
    method: "GET",
    url: "/me/skin",
    headers: authHeader,
  });
  assert.equal(initialGet.statusCode, 200);
  assert.deepEqual(initialGet.json(), {
    skin_model: "classic",
    skin_url: null,
    cape_url: null,
    updated_at: null,
  });

  // Reject non-PNG payload
  const badHeader = await app.inject({
    method: "PUT",
    url: "/me/skin",
    headers: authHeader,
    payload: {
      skin_png_base64: Buffer.from("definitely-not-a-png-file-at-all").toString("base64"),
      skin_model: "slim",
    },
  });
  assert.equal(badHeader.statusCode, 400);

  // Reject wrong PNG dimensions (32x32)
  const wrongDims = await app.inject({
    method: "PUT",
    url: "/me/skin",
    headers: authHeader,
    payload: {
      skin_png_base64: buildMinimalValidPng(32, 32).toString("base64"),
      skin_model: "classic",
    },
  });
  assert.equal(wrongDims.statusCode, 400);
  assert.equal(wrongDims.json().error, "INVALID_SKIN_DIMENSIONS");

  // Reject oversized PNG (> 64 KB)
  const hugePng = Buffer.concat([buildMinimalValidPng(64, 64), Buffer.alloc(66_000)]);
  const tooLarge = await app.inject({
    method: "PUT",
    url: "/me/skin",
    headers: authHeader,
    payload: {
      skin_png_base64: hugePng.toString("base64"),
    },
  });
  assert.equal(tooLarge.statusCode, 400);
  assert.equal(tooLarge.json().error, "PNG_TOO_LARGE");

  // Valid 64x64 slim skin + 64x32 cape -> 200 OK
  const skinPng = buildMinimalValidPng(64, 64);
  const capePng = buildMinimalValidPng(64, 32);
  const uploadRes = await app.inject({
    method: "PUT",
    url: "/me/skin",
    headers: authHeader,
    payload: {
      skin_png_base64: `data:image/png;base64,${skinPng.toString("base64")}`,
      skin_model: "slim",
      cape_png_base64: capePng.toString("base64"),
    },
  });
  assert.equal(uploadRes.statusCode, 200);
  const uploadBody = uploadRes.json();
  assert.equal(uploadBody.skin_model, "slim");
  assert.ok(uploadBody.skin_url.endsWith(`/textures/skin/${uploadBody.skin_sha256}.png`));
  assert.ok(uploadBody.cape_url.endsWith(`/textures/cape/${uploadBody.cape_sha256}.png`));

  // GET /me/skin now returns the persisted skin and cape URLs
  const savedGet = await app.inject({
    method: "GET",
    url: "/me/skin",
    headers: authHeader,
  });
  assert.equal(savedGet.statusCode, 200);
  const savedGetBody = savedGet.json();
  assert.equal(savedGetBody.skin_model, "slim");
  assert.equal(savedGetBody.skin_url, uploadBody.skin_url);
  assert.equal(savedGetBody.cape_url, uploadBody.cape_url);
  assert.ok(typeof savedGetBody.updated_at === "string");

  // GET /textures/skin/:sha256.png & /textures/cape/:sha256.png serve PNG with immutable cache headers
  const skinGet = await app.inject({
    method: "GET",
    url: `/textures/skin/${uploadBody.skin_sha256}.png`,
  });
  assert.equal(skinGet.statusCode, 200);
  assert.equal(skinGet.headers["content-type"], "image/png");
  assert.match(String(skinGet.headers["cache-control"]), /immutable/);
  assert.deepEqual(skinGet.rawPayload, skinPng);

  const capeGet = await app.inject({
    method: "GET",
    url: `/textures/cape/${uploadBody.cape_sha256}.png`,
  });
  assert.equal(capeGet.statusCode, 200);
  assert.deepEqual(capeGet.rawPayload, capePng);

  // Yggdrasil signed profile includes custom SKIN (slim) + CAPE and valid RSA-SHA1 signature
  const metaRes = await app.inject({ method: "GET", url: "/" });
  const publicKeyPem = metaRes.json().signaturePublickey;

  const compactUuid = account.fpixel_uuid.replace(/-/g, "");
  const profRes = await app.inject({
    method: "GET",
    url: `/sessionserver/session/minecraft/profile/${compactUuid}?unsigned=false`,
  });
  assert.equal(profRes.statusCode, 200);
  const profBody = profRes.json();
  const texProp = profBody.properties[0];
  assert.equal(texProp.name, "textures");
  assert.equal(verifyYggdrasilSignature(texProp.value, texProp.signature, publicKeyPem), true);

  const decoded = JSON.parse(Buffer.from(texProp.value, "base64").toString("utf8"));
  assert.equal(decoded.textures.SKIN.url, uploadBody.skin_url);
  assert.equal(decoded.textures.SKIN.metadata.model, "slim");
  assert.equal(decoded.textures.CAPE.url, uploadBody.cape_url);

  // POST /api/profiles/minecraft resolves usernames -> compact UUIDs
  const lookupRes = await app.inject({
    method: "POST",
    url: "/api/profiles/minecraft",
    payload: ["skintester", "UnknownPlayer"],
  });
  assert.equal(lookupRes.statusCode, 200);
  assert.deepEqual(lookupRes.json(), [{ id: compactUuid, name: "SkinTester" }]);

  await app.close();
});
