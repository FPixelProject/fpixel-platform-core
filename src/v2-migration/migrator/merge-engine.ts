import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isSnapshotEmpty, parseSurvivalProfile } from "./survival-parser.js";
import type {
  CanonicalItemStack,
  LinkedClientRecord,
  MergedPlayerMigration,
  MinigameStats,
  RankResolution,
  SurvivalSnapshot,
  UserdataSnapshot,
  VaultBatch,
} from "./types.js";
import { createEmptyStats, parseUserdata } from "./userdata-parser.js";

const STRICT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Converts a decimal Xbox XUID ("2535471130814940") into a Floodgate UUID
 * ("00000000-0000-0000-0009-01ff601729dc") used by Floodgate flat-files in Fpixel2.
 */
export function xuidToFloodgateUuid(xuid: string): string | null {
  const trimmed = xuid.trim();
  if (!/^[0-9]{1,20}$/.test(trimmed)) {
    return null;
  }
  const n = BigInt(trimmed);
  if (n <= 0n || n > 0xffffffffffffffffn) {
    return null;
  }
  const low16 = n.toString(16).padStart(16, "0");
  return `00000000-0000-0000-${low16.slice(0, 4)}-${low16.slice(4, 16)}`;
}

export function resolveDiskUuid(client: Pick<LinkedClientRecord, "client_type" | "external_id">): string {
  if (client.client_type === "bedrock") {
    return xuidToFloodgateUuid(client.external_id) ?? client.external_id.toLowerCase();
  }
  return client.external_id.toLowerCase();
}

export function discoverAllV2Uuids(serverDir: string, ranksMap?: Map<string, RankResolution>): Set<string> {
  const uuids = new Set<string>();

  const scanDir = (dir: string, ext: string) => {
    if (!fs.existsSync(dir)) {
      return;
    }
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith(ext)) {
        continue;
      }
      const stem = file.slice(0, -ext.length).toLowerCase();
      if (STRICT_UUID_RE.test(stem)) {
        uuids.add(stem);
      }
    }
  };

  scanDir(path.join(serverDir, "plugins", "FPixelCore", "survival_data"), ".yml");
  scanDir(path.join(serverDir, "plugins", "FPixelCore", "userdata"), ".yml");
  scanDir(path.join(serverDir, "world", "players", "data"), ".dat");

  if (ranksMap) {
    for (const key of ranksMap.keys()) {
      if (STRICT_UUID_RE.test(key)) {
        uuids.add(key);
      }
    }
  }

  return uuids;
}

function itemCountScore(snapshot: SurvivalSnapshot): number {
  return (
    snapshot.inventory.length +
    snapshot.armor.length +
    (snapshot.offhand ? 1 : 0) +
    snapshot.enderChest.length
  );
}

function resolveHighestRank(
  diskUuid: string,
  externalUsername: string | null,
  userdataName: string | undefined,
  ranksMap: Map<string, RankResolution>,
): RankResolution {
  let best: RankResolution = { rankId: "MEMBER", rankWeight: 10 };
  const keys = new Set<string>([diskUuid.toLowerCase()]);

  const addName = (name?: string | null) => {
    if (!name) {
      return;
    }
    const lower = name.trim().toLowerCase();
    keys.add(lower);
    if (lower.startsWith(".")) {
      keys.add(lower.slice(1));
    } else {
      keys.add(`.${lower}`);
    }
  };

  addName(externalUsername);
  addName(userdataName);

  for (const k of keys) {
    const found = ranksMap.get(k);
    if (found && found.rankWeight > best.rankWeight) {
      best = found;
    }
  }

  return best;
}

function makeVaultBatch(
  fpixelUuid: string,
  clientType: LinkedClientRecord["client_type"],
  legacyUuid: string,
  containerType: VaultBatch["container_type"],
  dataVersion: number,
  items: CanonicalItemStack[],
): VaultBatch {
  const idempotencyKey = crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        fpixelUuid,
        legacyUuid,
        containerType,
        items,
      }),
      "utf8",
    )
    .digest("hex");

  return {
    idempotency_key: idempotencyKey,
    source_client_type: clientType,
    source_legacy_uuid: legacyUuid,
    container_type: containerType,
    data_version: dataVersion,
    items,
  };
}

export function buildMergedMigration(
  fpixelUuid: string,
  linkedClients: LinkedClientRecord[],
  serverDir: string,
  ranksMap: Map<string, RankResolution>,
): MergedPlayerMigration {
  interface ResolvedProfile {
    client: LinkedClientRecord;
    diskUuid: string;
    survival: SurvivalSnapshot | null;
    userdata: UserdataSnapshot | null;
  }

  const resolved: ResolvedProfile[] = linkedClients.map((client) => {
    const diskUuid = resolveDiskUuid(client);
    return {
      client,
      diskUuid,
      survival: parseSurvivalProfile(serverDir, diskUuid),
      userdata: parseUserdata(serverDir, diskUuid),
    };
  });

  // Sort deterministically so clone selection & primary selection never depend on DB row order
  resolved.sort((a, b) => {
    const aLevel = a.survival?.xpLevel ?? 0;
    const bLevel = b.survival?.xpLevel ?? 0;
    if (bLevel !== aLevel) {
      return bLevel - aLevel;
    }
    const aItems = a.survival ? itemCountScore(a.survival) : 0;
    const bItems = b.survival ? itemCountScore(b.survival) : 0;
    if (bItems !== aItems) {
      return bItems - aItems;
    }
    return a.diskUuid.localeCompare(b.diskUuid);
  });

  // 1. Rank: MAX(weight) across all linked UUIDs and names
  let bestRank: RankResolution = { rankId: "MEMBER", rankWeight: 10 };
  for (const r of resolved) {
    const candidate = resolveHighestRank(
      r.diskUuid,
      r.client.external_username,
      r.userdata?.name,
      ranksMap,
    );
    if (candidate.rankWeight > bestRank.rankWeight) {
      bestRank = candidate;
    }
  }

  // 2. Deduplicate cloned survival snapshots (e.g. Java v3 + v4 copy)
  const seenSurvivalHashes = new Set<string>();
  const dedupedCloneUuids: string[] = [];
  const nonCloneProfiles: ResolvedProfile[] = [];

  for (const r of resolved) {
    if (r.survival && !isSnapshotEmpty(r.survival)) {
      if (seenSurvivalHashes.has(r.survival.contentHash)) {
        dedupedCloneUuids.push(r.diskUuid);
        continue;
      }
      seenSurvivalHashes.add(r.survival.contentHash);
    }
    nonCloneProfiles.push(r);
  }

  // 3. Merge coins, level, experience & minigame stats across non-cloned profiles
  let totalCoins = 0;
  let maxLevel = 0;
  let maxExperience = 0;
  const mergedStats: MinigameStats = createEmptyStats();
  const secretsSet = new Set<string>();

  for (const r of nonCloneProfiles) {
    const ud = r.userdata;
    if (!ud) {
      continue;
    }
    totalCoins += ud.coins;
    maxLevel = Math.max(maxLevel, ud.level);
    maxExperience = Math.max(maxExperience, ud.experience);
    for (const s of ud.secrets) {
      secretsSet.add(s);
    }

    mergedStats.bedwars.wins += ud.stats.bedwars.wins;
    mergedStats.bedwars.losses += ud.stats.bedwars.losses;
    mergedStats.bedwars.kills += ud.stats.bedwars.kills;
    mergedStats.bedwars.finalKills += ud.stats.bedwars.finalKills;
    mergedStats.bedwars.bedsBroken += ud.stats.bedwars.bedsBroken;

    mergedStats.tntrun.wins += ud.stats.tntrun.wins;
    mergedStats.tntrun.losses += ud.stats.tntrun.losses;

    mergedStats.sumo.wins += ud.stats.sumo.wins;
    mergedStats.sumo.losses += ud.stats.sumo.losses;
    mergedStats.sumo.streak = Math.max(mergedStats.sumo.streak, ud.stats.sumo.streak);

    mergedStats.murdermystery.wins += ud.stats.murdermystery.wins;
    mergedStats.prophunt.wins += ud.stats.prophunt.wins;
  }

  // 4. Primary Survival Inventory vs. Claim Inbox / Migration Vault
  const nonEmptySurvival = nonCloneProfiles.filter(
    (r): r is ResolvedProfile & { survival: SurvivalSnapshot } =>
      r.survival !== null && !isSnapshotEmpty(r.survival),
  );

  let primaryInventory: MergedPlayerMigration["primaryInventory"] = null;
  const vaultBatches: VaultBatch[] = [];

  if (nonEmptySurvival.length > 0) {
    const primary = nonEmptySurvival[0];
    primaryInventory = {
      sourceLegacyUuid: primary.client.external_id,
      sourceClientType: primary.client.client_type,
      snapshot: primary.survival,
      checksum: primary.survival.contentHash,
    };

    for (let i = 1; i < nonEmptySurvival.length; i += 1) {
      const secondary = nonEmptySurvival[i];
      const secSurv = secondary.survival;

      const combinedSurvivalItems: CanonicalItemStack[] = [
        ...secSurv.inventory,
        ...secSurv.armor.map((a, idx) => ({ ...a, slot: 100 + idx })),
        ...(secSurv.offhand ? [{ ...secSurv.offhand, slot: 104 }] : []),
      ];

      if (combinedSurvivalItems.length > 0) {
        vaultBatches.push(
          makeVaultBatch(
            fpixelUuid,
            secondary.client.client_type,
            secondary.client.external_id,
            "survival_inventory",
            secSurv.dataVersion,
            combinedSurvivalItems,
          ),
        );
      }

      if (secSurv.enderChest.length > 0) {
        vaultBatches.push(
          makeVaultBatch(
            fpixelUuid,
            secondary.client.client_type,
            secondary.client.external_id,
            "ender_chest",
            secSurv.dataVersion,
            secSurv.enderChest,
          ),
        );
      }
    }
  }

  const secrets = Array.from(secretsSet).sort();
  const profileChecksum = crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        fpixelUuid,
        rank: bestRank,
        coins: totalCoins,
        level: maxLevel,
        experience: maxExperience,
        stats: mergedStats,
        secrets,
        linkedIds: nonCloneProfiles.map((p) => `${p.client.client_type}:${p.client.external_id}`),
      }),
      "utf8",
    )
    .digest("hex");

  return {
    fpixel_uuid: fpixelUuid,
    rank: bestRank,
    coins: totalCoins,
    level: maxLevel,
    experience: maxExperience,
    stats: mergedStats,
    secrets,
    profileChecksum,
    primaryInventory,
    vaultBatches,
    linkedCount: linkedClients.length,
    dedupedCloneUuids,
  };
}
