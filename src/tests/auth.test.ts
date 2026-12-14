import assert from "node:assert/strict";
import test from "node:test";
import { createTestApp } from "./helpers.js";

test("auth register, duplicate conflict, login, rate-limiting, and refresh rotation", async () => {
  const { app } = createTestApp();

  // Register
  const regRes = await app.inject({
    method: "POST",
    url: "/auth/register",
    payload: {
      username: "JayV",
      email: "jay@fpixel.net",
      password: "SuperSecretPassword123!",
      device_id: "macbook-m4",
      os: "macos",
    },
  });
  assert.equal(regRes.statusCode, 201);
  const regBody = regRes.json();
  assert.equal(regBody.account.username, "JayV");
  assert.equal(regBody.session.token_type, "Bearer");
  assert.ok(regBody.refresh_token);

  // Duplicate conflict
  const dupRes = await app.inject({
    method: "POST",
    url: "/auth/register",
    payload: {
      username: "JayV",
      email: "other@fpixel.net",
      password: "SuperSecretPassword123!",
    },
  });
  assert.equal(dupRes.statusCode, 409);

  // Refresh rotation works once, replay is rejected
  const refreshRes = await app.inject({
    method: "POST",
    url: "/auth/refresh",
    payload: { refresh_token: regBody.refresh_token },
  });
  assert.equal(refreshRes.statusCode, 200);
  const refreshed = refreshRes.json();
  assert.notEqual(refreshed.refresh_token, regBody.refresh_token);

  const replayRes = await app.inject({
    method: "POST",
    url: "/auth/refresh",
    payload: { refresh_token: regBody.refresh_token },
  });
  assert.equal(replayRes.statusCode, 401);

  // Failed logins trigger Redis rate-limit (max 3 in test config)
  for (let i = 0; i < 3; i += 1) {
    const bad = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: {
        identifier: "jay@fpixel.net",
        password: "WrongPassword!",
      },
    });
    assert.equal(bad.statusCode, 401);
  }

  const limited = await app.inject({
    method: "POST",
    url: "/auth/login",
    payload: {
      identifier: "jay@fpixel.net",
      password: "SuperSecretPassword123!",
    },
  });
  assert.equal(limited.statusCode, 429);
  assert.ok(limited.headers["retry-after"]);

  await app.close();
});

test("auth login succeeds with valid credentials", async () => {
  const { app } = createTestApp();

  await app.inject({
    method: "POST",
    url: "/auth/register",
    payload: {
      username: "PlayerOne",
      email: "p1@fpixel.net",
      password: "StrongPassword99!",
    },
  });

  const loginRes = await app.inject({
    method: "POST",
    url: "/auth/login",
    payload: {
      identifier: "PlayerOne",
      password: "StrongPassword99!",
      device_id: "linux-pc",
      os: "linux",
    },
  });
  assert.equal(loginRes.statusCode, 200);
  const body = loginRes.json();
  assert.equal(body.account.username, "PlayerOne");
  assert.equal(body.session.device_id, "linux-pc");
  assert.equal(body.session.os, "linux");

  await app.close();
});
