import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020Module, { type ErrorObject, type ValidateFunction } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import type {
  FPixelAccount,
  LinkedClient,
  SessionToken,
  UserPreferences,
  YggdrasilProfile,
} from "./types.js";

const Ajv2020 = Ajv2020Module as unknown as typeof Ajv2020Module.default;
const addFormats = addFormatsModule as unknown as (ajv: InstanceType<typeof Ajv2020>) => void;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "../..");

export interface ContractValidators {
  schemaDir: string;
  validateFPixelAccount: ValidateFunction<FPixelAccount>;
  validateLinkedClient: ValidateFunction<LinkedClient>;
  validateUserPreferences: ValidateFunction<UserPreferences>;
  validateSessionToken: ValidateFunction<SessionToken>;
  validateYggdrasilProfile: ValidateFunction<YggdrasilProfile>;
}

export function resolveContractsDir(overrideDir?: string): string {
  const candidates = [
    overrideDir ? path.resolve(overrideDir) : null,
    path.resolve(projectRoot, "../fpixel-contracts/schemas/v0.1.0"),
    path.resolve(projectRoot, "contracts/v0.1.0"),
  ].filter((item): item is string => Boolean(item));

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "user-preferences.schema.json"))) {
      return dir;
    }
  }

  throw new Error(
    `Could not locate v0.1.0 contract schemas. Checked: ${candidates.join(", ")}`,
  );
}

function readJsonSchema(dir: string, filename: string): Record<string, unknown> {
  const raw = fs.readFileSync(path.join(dir, filename), "utf8");
  return JSON.parse(raw) as Record<string, unknown>;
}

export function createContractValidators(overrideDir?: string): ContractValidators {
  const schemaDir = resolveContractsDir(overrideDir);
  const ajv = new Ajv2020({
    allErrors: true,
    strict: false,
  });
  addFormats(ajv);

  const schemaFiles = [
    "common.schema.json",
    "fpixel-account.schema.json",
    "linked-client.schema.json",
    "user-preferences.schema.json",
    "session-token.schema.json",
    "yggdrasil-profile.schema.json",
  ];

  const loaded = new Map<string, Record<string, unknown>>();
  for (const file of schemaFiles) {
    const schema = readJsonSchema(schemaDir, file);
    loaded.set(file, schema);
    ajv.addSchema(schema, `https://contracts.fpixel.net/v0.1.0/${file}`);
    // Also register relative filename key so $ref: "./common.schema.json#..." resolves cleanly
    ajv.addSchema(schema, `./${file}`);
  }

  const getValidator = <T>(file: string): ValidateFunction<T> => {
    const id = `https://contracts.fpixel.net/v0.1.0/${file}`;
    const fn = ajv.getSchema<T>(id);
    if (!fn) {
      throw new Error(`Compiled schema not found for ${id}`);
    }
    return fn;
  };

  return {
    schemaDir,
    validateFPixelAccount: getValidator<FPixelAccount>("fpixel-account.schema.json"),
    validateLinkedClient: getValidator<LinkedClient>("linked-client.schema.json"),
    validateUserPreferences: getValidator<UserPreferences>("user-preferences.schema.json"),
    validateSessionToken: getValidator<SessionToken>("session-token.schema.json"),
    validateYggdrasilProfile: getValidator<YggdrasilProfile>("yggdrasil-profile.schema.json"),
  };
}

export function formatAjvErrors(errors: ErrorObject[] | null | undefined): Array<{
  path: string;
  message: string;
  keyword: string;
}> {
  if (!errors) {
    return [];
  }
  return errors.map((err) => ({
    path: err.instancePath || "/",
    message: err.message ?? "Invalid value",
    keyword: err.keyword,
  }));
}
