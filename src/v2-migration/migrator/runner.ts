import type { DatabasePool } from "../../db/mariadb.js";
import {
  buildMergedMigration,
  discoverAllV2Uuids,
  resolveDiskUuid,
} from "./merge-engine.js";
import { loadLinkedClientsGrouped, persistMergedMigration } from "./persistence.js";
import { resolveFpixel2ServerDir } from "./survival-parser.js";
import type { LinkedClientRecord, MigrationReport } from "./types.js";
import { parseRanksFile } from "./userdata-parser.js";

export interface RunV2MigrationOptions {
  sourceDir: string;
  dryRun: boolean;
  db?: DatabasePool;
  linksOverride?: LinkedClientRecord[];
}

export async function runV2Migration(options: RunV2MigrationOptions): Promise<MigrationReport> {
  const serverDir = resolveFpixel2ServerDir(options.sourceDir);
  const ranksMap = parseRanksFile(serverDir);
  const discoveredUuids = discoverAllV2Uuids(serverDir, ranksMap);

  let groupedLinks: Map<string, LinkedClientRecord[]>;
  if (options.linksOverride) {
    groupedLinks = new Map();
    for (const link of options.linksOverride) {
      const list = groupedLinks.get(link.fpixel_uuid) ?? [];
      list.push(link);
      groupedLinks.set(link.fpixel_uuid, list);
    }
  } else if (options.db) {
    groupedLinks = await loadLinkedClientsGrouped(options.db);
  } else {
    groupedLinks = new Map();
  }

  const claimedDiskUuids = new Set<string>();
  for (const list of groupedLinks.values()) {
    for (const client of list) {
      claimedDiskUuids.add(resolveDiskUuid(client));
    }
  }

  const unclaimedV2Uuids = Array.from(discoveredUuids)
    .filter((uuid) => !claimedDiskUuids.has(uuid))
    .sort();

  const report: MigrationReport = {
    sourceDir: serverDir,
    dryRun: options.dryRun,
    discoveredV2Uuids: discoveredUuids.size,
    claimedLegacyUuids: claimedDiskUuids.size,
    unclaimedV2Uuids,
    accountsProcessed: 0,
    clonesDeduplicated: 0,
    profilesWritten: 0,
    inventoriesWritten: 0,
    vaultBatchesCreated: 0,
    vaultBatchesSkipped: 0,
    accounts: [],
  };

  for (const [fpixelUuid, clients] of groupedLinks.entries()) {
    const merged = buildMergedMigration(fpixelUuid, clients, serverDir, ranksMap);
    report.accountsProcessed += 1;
    report.clonesDeduplicated += merged.dedupedCloneUuids.length;

    if (!options.dryRun) {
      if (!options.db) {
        throw new Error("DatabasePool is required when dryRun is false");
      }
      const res = await persistMergedMigration(options.db, merged);
      if (res.profileWritten) {
        report.profilesWritten += 1;
      }
      if (res.inventoryWritten) {
        report.inventoriesWritten += 1;
      }
      report.vaultBatchesCreated += res.vaultCreated;
      report.vaultBatchesSkipped += res.vaultSkipped;
    } else {
      report.vaultBatchesCreated += merged.vaultBatches.length;
    }

    report.accounts.push({
      fpixel_uuid: fpixelUuid,
      rank: merged.rank,
      coins: merged.coins,
      level: merged.level,
      primarySource: merged.primaryInventory
        ? `${merged.primaryInventory.sourceClientType}:${merged.primaryInventory.sourceLegacyUuid} (${merged.primaryInventory.snapshot.source})`
        : undefined,
      vaultBatches: merged.vaultBatches.length,
      dedupedClones: merged.dedupedCloneUuids,
    });
  }

  return report;
}
