import assert from "node:assert/strict";
import test from "node:test";
import { createContractValidators } from "../contracts/loader.js";
import { createTestApp } from "./helpers.js";

const API_KEY = "test-internal-v2-api-key-32-chars!";

test("POST /internal/v2/claim enforces API key (503 when disabled, 401 when invalid)", async () => {
  const { app: disabledApp } = createTestApp({ internalV2: { apiKey: undefined } });
  const res503 = await disabledApp.inject({
    method: "POST",
    url: "/internal/v2/claim",
    payload: {},
  });
  assert.equal(res503.statusCode, 503);
  assert.equal(res503.json().error, "INTERNAL_V2_DISABLED");
  await disabledApp.close();

  const { app } = createTestApp();
  const missingKey = await app.inject({
    method: "POST",
    url: "/internal/v2/claim",
    payload: {},
  });
  assert.equal(missingKey.statusCode, 401);

  const wrongKey = await app.inject({
    method: "POST",
    url: "/internal/v2/claim",
    headers: { "x-internal-api-key": "wrong-key" },
    payload: {},
  });
  assert.equal(wrongKey.statusCode, 401);

  await app.close();
});

test("POST /internal/v2/claim links Java + Bedrock to one fpixel_uuid and prevents double claims", async () => {
  const { app } = createTestApp();
  const validators = createContractValidators();

  // Create two accounts
  const reg1 = await app.inject({
    method: "POST",
    url: "/auth/register",
    payload: {
      username: "JayV",
      email: "jay@fpixel.net",
      password: "Password123!",
    },
  });
  const acc1 = reg1.json().account;

  const reg2 = await app.inject({
    method: "POST",
    url: "/auth/register",
    payload: {
      username: "OtherPlayer",
      email: "other@fpixel.net",
      password: "Password123!",
    },
  });
  const acc2 = reg2.json().account;

  // 1. Valid Java claim -> 201 and matches LinkedClient v0.1.0 schema
  const javaClaim = await app.inject({
    method: "POST",
    url: "/internal/v2/claim",
    headers: { "x-internal-api-key": API_KEY },
    payload: {
      fpixel_uuid: acc1.fpixel_uuid,
      client_type: "java",
      legacy_uuid: "550E8400-E29B-41D4-A716-446655440000",
      external_username: "JayV_Java",
      legacy_source: "fpixel_v2",
    },
  });
  assert.equal(javaClaim.statusCode, 201);
  const javaBody = javaClaim.json();
  assert.equal(javaBody.fpixel_uuid, acc1.fpixel_uuid);
  assert.equal(javaBody.external_id, "550e8400-e29b-41d4-a716-446655440000");
  assert.equal(validators.validateLinkedClient(javaBody), true);

  // 2. Same fpixel_uuid can also link a Bedrock XUID (Java + Bedrock merge)
  const bedrockClaim = await app.inject({
    method: "POST",
    url: "/internal/v2/claim",
    headers: { "x-internal-api-key": API_KEY },
    payload: {
      fpixel_uuid: acc1.fpixel_uuid,
      client_type: "bedrock",
      legacy_uuid: "2535412345678901",
      external_username: ".JayV",
      legacy_source: "fpixel_v2",
    },
  });
  assert.equal(bedrockClaim.statusCode, 201);
  assert.equal(validators.validateLinkedClient(bedrockClaim.json()), true);

  // 3. Re-claiming same Java UUID for the same account -> 409 ALREADY_CLAIMED_BY_ACCOUNT
  const sameAccountDup = await app.inject({
    method: "POST",
    url: "/internal/v2/claim",
    headers: { "x-internal-api-key": API_KEY },
    payload: {
      fpixel_uuid: acc1.fpixel_uuid,
      client_type: "java",
      legacy_uuid: "550e8400-e29b-41d4-a716-446655440000",
      external_username: "JayV_Java",
    },
  });
  assert.equal(sameAccountDup.statusCode, 409);
  assert.equal(sameAccountDup.json().error, "ALREADY_CLAIMED_BY_ACCOUNT");

  // 4. Another account trying to claim already-claimed Java UUID -> 409 without leaking acc1 UUID
  const hijackAttempt = await app.inject({
    method: "POST",
    url: "/internal/v2/claim",
    headers: { "x-internal-api-key": API_KEY },
    payload: {
      fpixel_uuid: acc2.fpixel_uuid,
      client_type: "java",
      legacy_uuid: "550e8400-e29b-41d4-a716-446655440000",
      external_username: "JayV_Java",
    },
  });
  assert.equal(hijackAttempt.statusCode, 409);
  assert.equal(hijackAttempt.json().error, "LEGACY_CLIENT_ALREADY_CLAIMED");
  assert.equal(JSON.stringify(hijackAttempt.json()).includes(acc1.fpixel_uuid), false);

  // 5. Invalid Bedrock XUID (non-numeric) rejected by LinkedClient schema -> 400
  const badBedrock = await app.inject({
    method: "POST",
    url: "/internal/v2/claim",
    headers: { "x-internal-api-key": API_KEY },
    payload: {
      fpixel_uuid: acc2.fpixel_uuid,
      client_type: "bedrock",
      legacy_uuid: "not-a-numeric-xuid",
      external_username: ".BadPlayer",
    },
  });
  assert.equal(badBedrock.statusCode, 400);
  assert.equal(badBedrock.json().error, "VALIDATION_ERROR");

  // 6. Unknown fpixel_uuid -> 404
  const unknownAccount = await app.inject({
    method: "POST",
    url: "/internal/v2/claim",
    headers: { "x-internal-api-key": API_KEY },
    payload: {
      fpixel_uuid: "01941234-5678-7abc-8def-0123456789ab",
      client_type: "bedrock",
      legacy_uuid: "2535499999999999",
      external_username: ".Ghost",
    },
  });
  assert.equal(unknownAccount.statusCode, 404);
  assert.equal(unknownAccount.json().error, "ACCOUNT_NOT_FOUND");

  // 7. Bulk endpoint handles mixed valid + duplicate claims cleanly
  const bulkRes = await app.inject({
    method: "POST",
    url: "/internal/v2/claim/bulk",
    headers: { authorization: `ApiKey ${API_KEY}` },
    payload: {
      claims: [
        {
          fpixel_uuid: acc2.fpixel_uuid,
          client_type: "java",
          legacy_uuid: "660e8400-e29b-41d4-a716-446655440000",
          external_username: "OtherLegacy",
        },
        {
          fpixel_uuid: acc2.fpixel_uuid,
          client_type: "java",
          legacy_uuid: "550e8400-e29b-41d4-a716-446655440000",
          external_username: "JayV_Java",
        },
      ],
    },
  });
  assert.equal(bulkRes.statusCode, 200);
  const bulkBody = bulkRes.json();
  assert.equal(bulkBody.claimed.length, 1);
  assert.equal(bulkBody.conflicts.length, 1);
  assert.equal(bulkBody.errors.length, 0);

  await app.close();
});

test("POST /internal/v2/claim normalizes Fpixel2 Floodgate Bedrock UUIDs to XUIDs and detects cross-format conflicts", async () => {
  const { app } = createTestApp();
  const validators = createContractValidators();

  const reg1 = await app.inject({
    method: "POST",
    url: "/auth/register",
    payload: {
      username: "Minnieheks",
      email: "minnie@fpixel.net",
      password: "Password123!",
    },
  });
  const acc1 = reg1.json().account;

  const reg2 = await app.inject({
    method: "POST",
    url: "/auth/register",
    payload: {
      username: "Hijacker",
      email: "hijacker@fpixel.net",
      password: "Password123!",
    },
  });
  const acc2 = reg2.json().account;

  // 1. Real Fpixel2 Floodgate UUID for .minnieheks -> normalized to decimal XUID 2535471130814940
  const fgClaim = await app.inject({
    method: "POST",
    url: "/internal/v2/claim",
    headers: { "x-internal-api-key": API_KEY },
    payload: {
      fpixel_uuid: acc1.fpixel_uuid,
      client_type: "bedrock",
      legacy_uuid: "00000000-0000-0000-0009-01ff601729dc",
      external_username: ".minnieheks",
      legacy_source: "fpixel_v2",
    },
  });
  assert.equal(fgClaim.statusCode, 201);
  const fgBody = fgClaim.json();
  assert.equal(fgBody.external_id, "2535471130814940");
  assert.equal(validators.validateLinkedClient(fgBody), true);

  // 2. Re-claiming the same Bedrock account via decimal XUID -> 409 ALREADY_CLAIMED_BY_ACCOUNT
  const xuidDup = await app.inject({
    method: "POST",
    url: "/internal/v2/claim",
    headers: { "x-internal-api-key": API_KEY },
    payload: {
      fpixel_uuid: acc1.fpixel_uuid,
      client_type: "bedrock",
      legacy_uuid: "2535471130814940",
      external_username: ".minnieheks",
    },
  });
  assert.equal(xuidDup.statusCode, 409);
  assert.equal(xuidDup.json().error, "ALREADY_CLAIMED_BY_ACCOUNT");

  // 3. Another account claiming via uppercase Floodgate UUID -> 409 LEGACY_CLIENT_ALREADY_CLAIMED (no UUID leak)
  const fgHijack = await app.inject({
    method: "POST",
    url: "/internal/v2/claim",
    headers: { "x-internal-api-key": API_KEY },
    payload: {
      fpixel_uuid: acc2.fpixel_uuid,
      client_type: "bedrock",
      legacy_uuid: "00000000-0000-0000-0009-01FF601729DC",
      external_username: ".minnieheks",
    },
  });
  assert.equal(fgHijack.statusCode, 409);
  assert.equal(fgHijack.json().error, "LEGACY_CLIENT_ALREADY_CLAIMED");
  assert.equal(JSON.stringify(fgHijack.json()).includes(acc1.fpixel_uuid), false);

  // 4. All-zero Floodgate UUID rejected with 400 VALIDATION_ERROR
  const nullFg = await app.inject({
    method: "POST",
    url: "/internal/v2/claim",
    headers: { "x-internal-api-key": API_KEY },
    payload: {
      fpixel_uuid: acc2.fpixel_uuid,
      client_type: "bedrock",
      legacy_uuid: "00000000-0000-0000-0000-000000000000",
      external_username: ".Zero",
    },
  });
  assert.equal(nullFg.statusCode, 400);
  assert.equal(nullFg.json().error, "VALIDATION_ERROR");

  await app.close();
});

test("POST /internal/v2/claim canonicalizes undashed Java UUIDs and links offline v3 + online v4 + Bedrock", async () => {
  const { app } = createTestApp();
  const validators = createContractValidators();

  const reg1 = await app.inject({
    method: "POST",
    url: "/auth/register",
    payload: {
      username: "JayV_Real",
      email: "jay.real@fpixel.net",
      password: "Password123!",
    },
  });
  const acc1 = reg1.json().account;

  const reg2 = await app.inject({
    method: "POST",
    url: "/auth/register",
    payload: {
      username: "RivalPlayer",
      email: "rival@fpixel.net",
      password: "Password123!",
    },
  });
  const acc2 = reg2.json().account;

  // 1. Undashed Java offline v3 UUID -> canonical lowercase hyphenated UUID
  const javaOfflineClaim = await app.inject({
    method: "POST",
    url: "/internal/v2/claim",
    headers: { "x-internal-api-key": API_KEY },
    payload: {
      fpixel_uuid: acc1.fpixel_uuid,
      client_type: "java",
      legacy_uuid: "150c93d28bb4324dbb3f28a55111e649",
      external_username: "Jay_V0",
      legacy_source: "fpixel_v2",
    },
  });
  assert.equal(javaOfflineClaim.statusCode, 201);
  const offlineBody = javaOfflineClaim.json();
  assert.equal(offlineBody.external_id, "150c93d2-8bb4-324d-bb3f-28a55111e649");
  assert.equal(validators.validateLinkedClient(offlineBody), true);

  // 2. Dashed form for same account -> 409 ALREADY_CLAIMED_BY_ACCOUNT
  const dashedDup = await app.inject({
    method: "POST",
    url: "/internal/v2/claim",
    headers: { "x-internal-api-key": API_KEY },
    payload: {
      fpixel_uuid: acc1.fpixel_uuid,
      client_type: "java",
      legacy_uuid: "150c93d2-8bb4-324d-bb3f-28a55111e649",
      external_username: "Jay_V0",
    },
  });
  assert.equal(dashedDup.statusCode, 409);
  assert.equal(dashedDup.json().error, "ALREADY_CLAIMED_BY_ACCOUNT");

  // 3. Dashed form for another account -> 409 LEGACY_CLIENT_ALREADY_CLAIMED
  const dashedConflict = await app.inject({
    method: "POST",
    url: "/internal/v2/claim",
    headers: { "x-internal-api-key": API_KEY },
    payload: {
      fpixel_uuid: acc2.fpixel_uuid,
      client_type: "java",
      legacy_uuid: "150c93d2-8bb4-324d-bb3f-28a55111e649",
      external_username: "Jay_V0",
    },
  });
  assert.equal(dashedConflict.statusCode, 409);
  assert.equal(dashedConflict.json().error, "LEGACY_CLIENT_ALREADY_CLAIMED");

  // 4. Same fpixel_uuid also links Java online v4 UUID + Bedrock Floodgate UUID
  const javaOnlineClaim = await app.inject({
    method: "POST",
    url: "/internal/v2/claim",
    headers: { "x-internal-api-key": API_KEY },
    payload: {
      fpixel_uuid: acc1.fpixel_uuid,
      client_type: "java",
      legacy_uuid: "9c61a572-30f1-42cb-a4d4-baf9f91471ee",
      external_username: "Jay_V0",
      legacy_source: "fpixel_v2",
    },
  });
  assert.equal(javaOnlineClaim.statusCode, 201);
  assert.equal(validators.validateLinkedClient(javaOnlineClaim.json()), true);

  const bedrockClaim = await app.inject({
    method: "POST",
    url: "/internal/v2/claim",
    headers: { "x-internal-api-key": API_KEY },
    payload: {
      fpixel_uuid: acc1.fpixel_uuid,
      client_type: "bedrock",
      legacy_uuid: "00000000-0000-0000-0009-01f3ed2691f7",
      external_username: ".Smileygaming27",
      legacy_source: "fpixel_v2",
    },
  });
  assert.equal(bedrockClaim.statusCode, 201);
  assert.equal(bedrockClaim.json().external_id, "2535421957804535");
  assert.equal(validators.validateLinkedClient(bedrockClaim.json()), true);

  await app.close();
});
