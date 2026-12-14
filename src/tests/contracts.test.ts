import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createContractValidators } from "../contracts/loader.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "../..");
const siblingExamplesDir = path.resolve(projectRoot, "../fpixel-contracts/examples/v0.1.0");

test("v0.1.0 contract validators load and validate official example payloads", () => {
  const validators = createContractValidators();

  const readExample = (filename: string) =>
    JSON.parse(fs.readFileSync(path.join(siblingExamplesDir, filename), "utf8")) as unknown;

  assert.equal(
    validators.validateFPixelAccount(readExample("fpixel-account.example.json")),
    true,
  );
  assert.equal(
    validators.validateLinkedClient(readExample("linked-client.example.json")),
    true,
  );
  assert.equal(
    validators.validateUserPreferences(readExample("user-preferences.example.json")),
    true,
  );
  assert.equal(
    validators.validateSessionToken(readExample("session-token.example.json")),
    true,
  );
  assert.equal(
    validators.validateYggdrasilProfile(readExample("yggdrasil-profile.example.json")),
    true,
  );
});

test("UserPreferences schema rejects unknown fields and invalid fps_limit", () => {
  const validators = createContractValidators();
  const valid = JSON.parse(
    fs.readFileSync(path.join(siblingExamplesDir, "user-preferences.example.json"), "utf8"),
  ) as Record<string, unknown>;

  const withExtra = { ...valid, unexpected_field: true };
  assert.equal(validators.validateUserPreferences(withExtra), false);

  const withBadFps = structuredClone(valid) as {
    device_specific: { fps_limit: number };
  };
  withBadFps.device_specific.fps_limit = 15; // invalid (must be 0 or 30..1000)
  assert.equal(validators.validateUserPreferences(withBadFps), false);
});
