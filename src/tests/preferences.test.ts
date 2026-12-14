import assert from "node:assert/strict";
import test from "node:test";
import { createTestApp } from "./helpers.js";

function makePreferences(fpixelUuid: string, updatedAt: string, sensitivity = 1.0) {
  return {
    fpixel_uuid: fpixelUuid,
    schema_version: "0.1.0",
    updated_at: updatedAt,
    account_wide: {
      keybinds: {
        "move.forward": "KeyW",
        "action.jump": "Space",
      },
      mouse: {
        sensitivity,
        invert_y: false,
        raw_input: true,
      },
      controller: {
        enabled: true,
        sensitivity: 1.2,
        deadzone: 0.1,
        invert_y: false,
        mappings: {
          "action.jump": "ButtonSouth",
        },
      },
    },
    device_specific: {
      device_id: "macbook-air-m4",
      os: "macos",
      resolution: {
        width: 2560,
        height: 1664,
        refresh_rate: 60,
        display_mode: "borderless",
      },
      gpu: {
        preferred_adapter: "Apple M4",
        renderer: "metal",
        vsync: true,
      },
      fps_limit: 60,
    },
  };
}

test("GET/PUT /me/preferences enforces JWT, JSON Schema, and updated_at 409 Conflict", async () => {
  const { app } = createTestApp();

  // Unauthenticated -> 401
  const unauth = await app.inject({ method: "GET", url: "/me/preferences" });
  assert.equal(unauth.statusCode, 401);

  // Register account
  const regRes = await app.inject({
    method: "POST",
    url: "/auth/register",
    payload: {
      username: "PrefUser",
      email: "prefs@fpixel.net",
      password: "PrefPassword123!",
      device_id: "macbook-air-m4",
      os: "macos",
    },
  });
  const { account, session } = regRes.json();
  const authHeader = { authorization: `Bearer ${session.access_token}` };

  // Empty -> 404
  const emptyGet = await app.inject({
    method: "GET",
    url: "/me/preferences",
    headers: authHeader,
  });
  assert.equal(emptyGet.statusCode, 404);

  // Invalid schema -> 400
  const badPut = await app.inject({
    method: "PUT",
    url: "/me/preferences",
    headers: authHeader,
    payload: { fpixel_uuid: account.fpixel_uuid },
  });
  assert.equal(badPut.statusCode, 400);

  // Mismatched fpixel_uuid -> 403
  const otherUuidPrefs = makePreferences(
    "01941234-5678-7abc-8def-0123456789ab",
    "2026-12-14T16:00:00Z",
  );
  const wrongUser = await app.inject({
    method: "PUT",
    url: "/me/preferences",
    headers: authHeader,
    payload: otherUuidPrefs,
  });
  assert.equal(wrongUser.statusCode, 403);

  // Valid initial PUT -> 200
  const initialPrefs = makePreferences(account.fpixel_uuid, "2026-12-14T16:00:00Z", 1.5);
  const firstPut = await app.inject({
    method: "PUT",
    url: "/me/preferences",
    headers: authHeader,
    payload: initialPrefs,
  });
  assert.equal(firstPut.statusCode, 200);
  assert.equal(firstPut.json().account_wide.mouse.sensitivity, 1.5);

  // Older timestamp -> 409 Conflict returning server_preferences
  const stalePrefs = makePreferences(account.fpixel_uuid, "2026-12-14T15:55:00Z", 0.5);
  const conflictPut = await app.inject({
    method: "PUT",
    url: "/me/preferences",
    headers: authHeader,
    payload: stalePrefs,
  });
  assert.equal(conflictPut.statusCode, 409);
  const conflictBody = conflictPut.json();
  assert.equal(conflictBody.error, "PREFERENCES_CONFLICT");
  assert.equal(conflictBody.server_updated_at, "2026-12-14T16:00:00Z");
  assert.equal(conflictBody.server_preferences.account_wide.mouse.sensitivity, 1.5);

  // Newer timestamp -> 200 overwrite
  const newerPrefs = makePreferences(account.fpixel_uuid, "2026-12-14T16:05:00Z", 2.0);
  const secondPut = await app.inject({
    method: "PUT",
    url: "/me/preferences",
    headers: authHeader,
    payload: newerPrefs,
  });
  assert.equal(secondPut.statusCode, 200);

  // GET returns latest
  const finalGet = await app.inject({
    method: "GET",
    url: "/me/preferences?device_id=macbook-air-m4",
    headers: authHeader,
  });
  assert.equal(finalGet.statusCode, 200);
  assert.equal(finalGet.json().account_wide.mouse.sensitivity, 2.0);

  await app.close();
});
