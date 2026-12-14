import type { LegacyClientType } from "../../contracts/types.js";

export interface CanonicalItemStack {
  slot: number;
  item_id: string;
  count: number;
  data_version: number;
  components: Record<string, unknown>;
  raw_nbt_base64?: string;
}

export type SurvivalSourceKind =
  | "survival_data_yml"
  | "survival_data_bak"
  | "survival_data_seed"
  | "imported_json"
  | "vanilla_nbt_dat";

export interface SurvivalSnapshot {
  source: SurvivalSourceKind;
  sourcePath: string;
  legacyUuid: string;
  dataVersion: number;
  inventory: CanonicalItemStack[];
  armor: CanonicalItemStack[];
  offhand: CanonicalItemStack | null;
  enderChest: CanonicalItemStack[];
  xpLevel: number;
  xpProgress: number;
  health: number;
  foodLevel: number;
  contentHash: string;
}

export interface MinigameStats {
  bedwars: {
    wins: number;
    losses: number;
    kills: number;
    finalKills: number;
    bedsBroken: number;
  };
  tntrun: {
    wins: number;
    losses: number;
  };
  sumo: {
    wins: number;
    losses: number;
    streak: number;
  };
  murdermystery: {
    wins: number;
  };
  prophunt: {
    wins: number;
  };
}

export interface UserdataSnapshot {
  legacyUuid: string;
  name?: string;
  coins: number;
  level: number;
  experience: number;
  visibility?: string;
  secrets: string[];
  stats: MinigameStats;
  sourcePath: string;
}

export interface RankResolution {
  rankId: "OWNER" | "ADMIN" | "MODERATOR" | "DONOR" | "MEMBER";
  rankWeight: number;
}

export interface LinkedClientRecord {
  link_id: string;
  fpixel_uuid: string;
  client_type: LegacyClientType;
  external_id: string;
  external_username: string | null;
}

export interface VaultBatch {
  idempotency_key: string;
  source_client_type: LegacyClientType;
  source_legacy_uuid: string;
  container_type: "survival_inventory" | "ender_chest" | "player_world";
  data_version: number;
  items: CanonicalItemStack[];
}

export interface MergedPlayerMigration {
  fpixel_uuid: string;
  rank: RankResolution;
  coins: number;
  level: number;
  experience: number;
  stats: MinigameStats;
  secrets: string[];
  profileChecksum: string;
  primaryInventory: {
    sourceLegacyUuid: string;
    sourceClientType: LegacyClientType;
    snapshot: SurvivalSnapshot;
    checksum: string;
  } | null;
  vaultBatches: VaultBatch[];
  linkedCount: number;
  dedupedCloneUuids: string[];
}

export interface MigrationReport {
  sourceDir: string;
  dryRun: boolean;
  discoveredV2Uuids: number;
  claimedLegacyUuids: number;
  unclaimedV2Uuids: string[];
  accountsProcessed: number;
  clonesDeduplicated: number;
  profilesWritten: number;
  inventoriesWritten: number;
  vaultBatchesCreated: number;
  vaultBatchesSkipped: number;
  accounts: Array<{
    fpixel_uuid: string;
    rank: RankResolution;
    coins: number;
    level: number;
    primarySource?: string;
    vaultBatches: number;
    dedupedClones: string[];
  }>;
}
