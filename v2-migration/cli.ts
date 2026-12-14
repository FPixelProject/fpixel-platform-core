import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "../src/config/env.js";
import { createMariaDbPool } from "../src/db/mariadb.js";
import { runMigrations } from "../src/db/migrator.js";
import { runV2Migration } from "../src/v2-migration/migrator/runner.js";
import type { LinkedClientRecord } from "../src/v2-migration/migrator/types.js";

interface CliArgs {
  source?: string;
  dryRun: boolean;
  offline: boolean;
  linksPath?: string;
  json: boolean;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    dryRun: false,
    offline: false,
    json: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--source" && argv[i + 1]) {
      args.source = argv[i + 1];
      i += 1;
    } else if (token === "--dry-run") {
      args.dryRun = true;
    } else if (token === "--offline") {
      args.offline = true;
    } else if (token === "--links" && argv[i + 1]) {
      args.linksPath = argv[i + 1];
      i += 1;
    } else if (token === "--json") {
      args.json = true;
    }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.source) {
    console.error(
      "Usage: npm run migrate:v2 -- --source <path-to-Fpixel2> [--dry-run] [--offline] [--links <links.json>] [--json]",
    );
    process.exit(1);
  }

  const sourceDir = path.resolve(args.source);
  if (!fs.existsSync(sourceDir)) {
    console.error(`Source directory does not exist: ${sourceDir}`);
    process.exit(1);
  }

  let linksOverride: LinkedClientRecord[] | undefined;
  if (args.linksPath) {
    linksOverride = JSON.parse(
      fs.readFileSync(path.resolve(args.linksPath), "utf8"),
    ) as LinkedClientRecord[];
  }

  let db: ReturnType<typeof createMariaDbPool> | undefined;
  try {
    if (!args.offline) {
      const config = loadConfig();
      db = createMariaDbPool(config.mariadb);
      try {
        await db.ping();
        if (!args.dryRun) {
          await runMigrations(db);
        }
      } catch (err) {
        if (args.dryRun) {
          console.warn(
            "Warning: MariaDB unavailable during --dry-run; continuing with discovery only (pass --links or --offline to silence).",
          );
          await db.end().catch(() => {});
          db = undefined;
        } else {
          throw err;
        }
      }
    }

    const report = await runV2Migration({
      sourceDir,
      dryRun: args.dryRun,
      db,
      linksOverride,
    });

    if (args.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`FPixel v2 → v3 Migration Report (${report.dryRun ? "DRY-RUN" : "COMMITTED"})`);
      console.log(`  Source server dir   : ${report.sourceDir}`);
      console.log(`  Discovered v2 UUIDs : ${report.discoveredV2Uuids}`);
      console.log(`  Claimed legacy UUIDs: ${report.claimedLegacyUuids}`);
      console.log(`  Unclaimed v2 UUIDs  : ${report.unclaimedV2Uuids.length}`);
      console.log(`  Accounts processed  : ${report.accountsProcessed}`);
      console.log(`  Clones deduplicated : ${report.clonesDeduplicated}`);
      if (!report.dryRun) {
        console.log(`  Profiles written    : ${report.profilesWritten}`);
        console.log(`  Inventories written : ${report.inventoriesWritten}`);
      }
      console.log(
        `  Vault batches       : ${report.vaultBatchesCreated} created, ${report.vaultBatchesSkipped} skipped (idempotent)`,
      );
      if (report.unclaimedV2Uuids.length > 0) {
        console.log("  Unclaimed profiles  :");
        for (const uuid of report.unclaimedV2Uuids) {
          console.log(`    - ${uuid}`);
        }
      }
    }
  } finally {
    if (db) {
      await db.end().catch(() => {});
    }
  }
}

void main();
