import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import type { MinigameStats, RankResolution, UserdataSnapshot } from "./types.js";

const RANK_WEIGHTS: Record<RankResolution["rankId"], number> = {
  OWNER: 100,
  ADMIN: 90,
  MODERATOR: 80,
  DONOR: 50,
  MEMBER: 10,
};

export function normalizeRank(rawRank: string): RankResolution {
  const upper = rawRank.trim().toUpperCase();
  if (upper === "OWNER") {
    return { rankId: "OWNER", rankWeight: RANK_WEIGHTS.OWNER };
  }
  if (upper === "ADMIN") {
    return { rankId: "ADMIN", rankWeight: RANK_WEIGHTS.ADMIN };
  }
  if (upper === "MODERATOR" || upper === "MOD") {
    return { rankId: "MODERATOR", rankWeight: RANK_WEIGHTS.MODERATOR };
  }
  if (
    upper === "DONOR" ||
    upper === "VIP" ||
    upper === "VIP_PLUS" ||
    upper === "MVP" ||
    upper === "YOUTUBE"
  ) {
    return { rankId: "DONOR", rankWeight: RANK_WEIGHTS.DONOR };
  }
  return { rankId: "MEMBER", rankWeight: RANK_WEIGHTS.MEMBER };
}

export function createEmptyStats(): MinigameStats {
  return {
    bedwars: { wins: 0, losses: 0, kills: 0, finalKills: 0, bedsBroken: 0 },
    tntrun: { wins: 0, losses: 0 },
    sumo: { wins: 0, losses: 0, streak: 0 },
    murdermystery: { wins: 0 },
    prophunt: { wins: 0 },
  };
}

function num(val: unknown, fallback = 0): number {
  return typeof val === "number" && Number.isFinite(val) ? val : fallback;
}

export function parseRanksFile(serverDir: string): Map<string, RankResolution> {
  const ranksMap = new Map<string, RankResolution>();
  const ranksFile = path.join(serverDir, "plugins", "FPixelCore", "ranks.yml");
  if (!fs.existsSync(ranksFile)) {
    return ranksMap;
  }

  const raw = fs.readFileSync(ranksFile, "utf8");
  const doc = YAML.parse(raw, { merge: true, uniqueKeys: false });
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    return ranksMap;
  }

  const root = doc as Record<string, unknown>;
  const entries =
    root.ranks && typeof root.ranks === "object" && !Array.isArray(root.ranks)
      ? (root.ranks as Record<string, unknown>)
      : root;

  for (const [key, value] of Object.entries(entries)) {
    if (typeof value !== "string") {
      continue;
    }
    const normalizedKey = key.trim().toLowerCase();
    const resolved = normalizeRank(value);
    ranksMap.set(normalizedKey, resolved);
    if (normalizedKey.startsWith(".")) {
      ranksMap.set(normalizedKey.slice(1), resolved);
    }
  }

  return ranksMap;
}

export function parseUserdata(serverDir: string, legacyUuid: string): UserdataSnapshot | null {
  const uuid = legacyUuid.toLowerCase();
  const filePath = path.join(serverDir, "plugins", "FPixelCore", "userdata", `${uuid}.yml`);
  if (!fs.existsSync(filePath)) {
    return null;
  }

  const raw = fs.readFileSync(filePath, "utf8");
  const doc = (YAML.parse(raw, { merge: true, uniqueKeys: false }) ?? {}) as Record<string, unknown>;

  const statsRoot =
    doc.stats && typeof doc.stats === "object" && !Array.isArray(doc.stats)
      ? (doc.stats as Record<string, unknown>)
      : {};
  const bw = (statsRoot.bedwars ?? {}) as Record<string, unknown>;
  const tnt = (statsRoot.tntrun ?? {}) as Record<string, unknown>;
  const sumo = (statsRoot.sumo ?? {}) as Record<string, unknown>;
  const mm = (statsRoot.murdermystery ?? {}) as Record<string, unknown>;
  const ph = (statsRoot.prophunt ?? {}) as Record<string, unknown>;

  const stats: MinigameStats = {
    bedwars: {
      wins: Math.trunc(num(bw.wins)),
      losses: Math.trunc(num(bw.losses)),
      kills: Math.trunc(num(bw.kills)),
      finalKills: Math.trunc(num(bw.finalKills)),
      bedsBroken: Math.trunc(num(bw.bedsBroken)),
    },
    tntrun: {
      wins: Math.trunc(num(tnt.wins)),
      losses: Math.trunc(num(tnt.losses)),
    },
    sumo: {
      wins: Math.trunc(num(sumo.wins)),
      losses: Math.trunc(num(sumo.losses)),
      streak: Math.trunc(num(sumo.streak)),
    },
    murdermystery: {
      wins: Math.trunc(num(mm.wins)),
    },
    prophunt: {
      wins: Math.trunc(num(ph.wins)),
    },
  };

  const secrets = Array.isArray(doc.secrets)
    ? doc.secrets.filter((s): s is string => typeof s === "string")
    : [];

  return {
    legacyUuid: uuid,
    name: typeof doc.name === "string" ? doc.name : undefined,
    coins: Math.trunc(num(doc.coins)),
    level: Math.trunc(num(doc.level)),
    experience: num(doc.experience),
    visibility: typeof doc.visibility === "string" ? doc.visibility : undefined,
    secrets,
    stats,
    sourcePath: filePath,
  };
}
