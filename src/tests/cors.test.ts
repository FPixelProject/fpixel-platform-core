import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createTestApp } from "./helpers.js";

describe("CORS preflight & headers", () => {
  it("allows Vite dev origin on OPTIONS /auth/login preflight", async () => {
    const { app } = createTestApp();
    try {
      const res = await app.inject({
        method: "OPTIONS",
        url: "/auth/login",
        headers: {
          origin: "http://localhost:1420",
          "access-control-request-method": "POST",
          "access-control-request-headers": "content-type",
        },
      });

      assert.equal(res.statusCode, 204);
      assert.equal(res.headers["access-control-allow-origin"], "http://localhost:1420");
      assert.equal(res.headers["access-control-allow-credentials"], "true");
    } finally {
      await app.close();
    }
  });

  it("allows tauri://localhost origin on OPTIONS /auth/login preflight", async () => {
    const { app } = createTestApp();
    try {
      const res = await app.inject({
        method: "OPTIONS",
        url: "/auth/login",
        headers: {
          origin: "tauri://localhost",
          "access-control-request-method": "POST",
          "access-control-request-headers": "content-type, authorization",
        },
      });

      assert.equal(res.statusCode, 204);
      assert.equal(res.headers["access-control-allow-origin"], "tauri://localhost");
      assert.equal(res.headers["access-control-allow-credentials"], "true");
    } finally {
      await app.close();
    }
  });

  it("does not emit Access-Control-Allow-Origin for untrusted origins", async () => {
    const { app } = createTestApp();
    try {
      const res = await app.inject({
        method: "OPTIONS",
        url: "/auth/login",
        headers: {
          origin: "https://untrusted.example",
          "access-control-request-method": "POST",
        },
      });

      assert.equal(res.headers["access-control-allow-origin"], undefined);
    } finally {
      await app.close();
    }
  });
});
