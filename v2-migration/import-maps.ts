import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "../src/config/env.js";
import { createMariaDbPool } from "../src/db/mariadb.js";
import {
  importV2CustomMaps,
  type V2CustomMapEntry,
} from "../src/modules/maps/v2-maps-importer.js";

function parseArgs(argv: string[]): { file?: string; dryRun: boolean } {
  let file: string | undefined;
  let dryRun = false;
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--file" && argv[i + 1]) {
      file = argv[i + 1];
      i += 1;
    } else if (token === "--dry-run") {
      dryRun = true;
    }
  }
  return { file, dryRun };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.file) {
    console.error("Usage: npm run migrate:v2:maps -- --file <path-to-custom_maps.json> [--dry-run]");
    process.exit(1);
  }

  const resolvedPath = path.resolve(args.file);
  const raw = fs.readFileSync(resolvedPath, "utf8");
  const parsed = JSON.parse(raw) as Record<string, V2CustomMapEntry> | V2CustomMapEntry[];

  const config = loadConfig();
  const db = createMariaDbPool(config.mariadb);
  try {
    await db.ping();
    const summary = await importV2CustomMaps(db, parsed, { dryRun: args.dryRun });
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await db.end();
  }
}

main().catch((err) => {
  console.error("v2 maps import failed:", err);
  process.exit(1);
});
