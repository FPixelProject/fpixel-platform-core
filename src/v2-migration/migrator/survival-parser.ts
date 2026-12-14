import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { isLobbyItem } from "./lobby-filter.js";
import { nbtToJsonCompatible, parseNbtBuffer, type NbtCompound } from "./nbt-parser.js";
import type { CanonicalItemStack, SurvivalSnapshot, SurvivalSourceKind } from "./types.js";

const DEFAULT_DATA_VERSION = 5023;
const STRICT_UUID_DAT_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\.dat$/;

export function resolveFpixel2ServerDir(sourceDir: string): string {
  const resolved = path.resolve(sourceDir);
  const nestedServer = path.join(resolved, "server");
  if (
    fs.existsSync(path.join(nestedServer, "plugins")) ||
    fs.existsSync(path.join(nestedServer, "world"))
  ) {
    return nestedServer;
  }
  return resolved;
}

function normalizeComponents(rawComponents: unknown): Record<string, unknown> {
  if (!rawComponents || typeof rawComponents !== "object" || Array.isArray(rawComponents)) {
    return {};
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawComponents as Record<string, unknown>)) {
    if (typeof v === "string") {
      const trimmed = v.trim();
      if (
        (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
        (trimmed.startsWith("[") && trimmed.endsWith("]"))
      ) {
        try {
          out[k] = JSON.parse(trimmed);
          continue;
        } catch {
          // keep literal string
        }
      }
    }
    out[k] = v;
  }
  return out;
}

function parseYamlItem(raw: unknown, slot: number, fallbackDataVersion: number): CanonicalItemStack | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const itemIdRaw = typeof obj.id === "string" ? obj.id : typeof obj.type === "string" ? obj.type : null;
  if (!itemIdRaw || itemIdRaw.toLowerCase() === "minecraft:air" || itemIdRaw.toLowerCase() === "air") {
    return null;
  }
  const itemId = itemIdRaw.includes(":") ? itemIdRaw : `minecraft:${itemIdRaw.toLowerCase()}`;
  const count = typeof obj.count === "number" ? obj.count : typeof obj.amount === "number" ? obj.amount : 1;
  const dataVersion = typeof obj.DataVersion === "number" ? obj.DataVersion : fallbackDataVersion;

  let components = normalizeComponents(obj.components);
  if (Object.keys(components).length === 0 && obj.meta && typeof obj.meta === "object") {
    components = normalizeComponents(obj.meta);
  }

  const parsed: CanonicalItemStack = {
    slot,
    item_id: itemId,
    count: Math.max(1, Math.trunc(count)),
    data_version: dataVersion,
    components,
  };

  return isLobbyItem(parsed) ? null : parsed;
}

function parseItemList(
  rawList: unknown,
  startSlot: number,
  maxSlots: number,
  dataVersion: number,
): CanonicalItemStack[] {
  if (!Array.isArray(rawList)) {
    return [];
  }
  const items: CanonicalItemStack[] = [];
  const limit = Math.min(rawList.length, startSlot + maxSlots);
  for (let i = startSlot; i < limit; i += 1) {
    const item = parseYamlItem(rawList[i], i - startSlot, dataVersion);
    if (item) {
      items.push(item);
    }
  }
  return items;
}

function computeContentHash(snapshot: Omit<SurvivalSnapshot, "contentHash">): string {
  const payload = JSON.stringify({
    inventory: snapshot.inventory,
    armor: snapshot.armor,
    offhand: snapshot.offhand,
    enderChest: snapshot.enderChest,
    xpLevel: snapshot.xpLevel,
  });
  return crypto.createHash("sha256").update(payload, "utf8").digest("hex");
}

function parseBukkitSurvivalYaml(
  filePath: string,
  legacyUuid: string,
  source: SurvivalSourceKind,
): SurvivalSnapshot {
  const raw = fs.readFileSync(filePath, "utf8");
  const doc = (YAML.parse(raw, { merge: true, uniqueKeys: false }) ?? {}) as Record<string, unknown>;
  const dataVersion = typeof doc.DataVersion === "number" ? doc.DataVersion : DEFAULT_DATA_VERSION;

  const rawInv = Array.isArray(doc.inventory) ? doc.inventory : [];
  // Bukkit stores slots 0..35 main, 36..39 armor, 40 offhand inside inventory AND repeats armor/offhand separately.
  const inventory = parseItemList(rawInv, 0, 36, dataVersion);

  const rawArmor = Array.isArray(doc.armor) && doc.armor.length > 0 ? doc.armor : rawInv.slice(36, 40);
  const armor = parseItemList(rawArmor, 0, 4, dataVersion);

  const rawOffhand = doc.offhand ?? (rawInv.length > 40 ? rawInv[40] : null);
  const offhand = parseYamlItem(rawOffhand, 0, dataVersion);

  const enderChest = parseItemList(doc.enderchest, 0, 27, dataVersion);

  const xpLevel = typeof doc.level === "number" ? Math.trunc(doc.level) : 0;
  const xpProgress = typeof doc.exp === "number" ? doc.exp : 0;
  const health = typeof doc.health === "number" ? doc.health : 20;
  const foodLevel = typeof doc.food === "number" ? Math.trunc(doc.food) : 20;

  const partial: Omit<SurvivalSnapshot, "contentHash"> = {
    source,
    sourcePath: filePath,
    legacyUuid,
    dataVersion,
    inventory,
    armor,
    offhand,
    enderChest,
    xpLevel,
    xpProgress,
    health,
    foodLevel,
  };

  return {
    ...partial,
    contentHash: computeContentHash(partial),
  };
}

function parseImportedJson(filePath: string, legacyUuid: string): SurvivalSnapshot {
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>;
  const dataVersion = typeof raw.DataVersion === "number" ? raw.DataVersion : DEFAULT_DATA_VERSION;

  const inventory = parseItemList(raw.inventory, 0, 36, dataVersion);
  const eq = (raw.equipment && typeof raw.equipment === "object"
    ? raw.equipment
    : {}) as Record<string, unknown>;
  const armorOrder = ["feet", "legs", "chest", "head"];
  const armor: CanonicalItemStack[] = [];
  for (let i = 0; i < armorOrder.length; i += 1) {
    const item = parseYamlItem(eq[armorOrder[i]], i, dataVersion);
    if (item) {
      armor.push(item);
    }
  }
  const offhand = parseYamlItem(eq.offhand, 0, dataVersion);
  const enderChest = parseItemList(raw.enderchest, 0, 27, dataVersion);

  const xpLevel = typeof raw.level === "number" ? Math.trunc(raw.level) : 0;
  const xpProgress = typeof raw.exp === "number" ? raw.exp : 0;
  const health = typeof raw.health === "number" ? raw.health : 20;
  const foodLevel = typeof raw.food === "number" ? Math.trunc(raw.food) : 20;

  const partial: Omit<SurvivalSnapshot, "contentHash"> = {
    source: "imported_json",
    sourcePath: filePath,
    legacyUuid,
    dataVersion,
    inventory,
    armor,
    offhand,
    enderChest,
    xpLevel,
    xpProgress,
    health,
    foodLevel,
  };

  return {
    ...partial,
    contentHash: computeContentHash(partial),
  };
}

function parseNbtItem(
  compound: NbtCompound,
  fallbackSlot: number,
  dataVersion: number,
): CanonicalItemStack | null {
  const json = nbtToJsonCompatible(compound) as Record<string, unknown>;
  const idRaw = typeof json.id === "string" ? json.id : null;
  if (!idRaw || idRaw.toLowerCase() === "minecraft:air") {
    return null;
  }
  const slot = typeof json.Slot === "number" ? json.Slot : fallbackSlot;
  const count = typeof json.count === "number" ? json.count : typeof json.Count === "number" ? json.Count : 1;
  const components = normalizeComponents(json.components ?? json.tag);

  const item: CanonicalItemStack = {
    slot,
    item_id: idRaw,
    count: Math.max(1, Math.trunc(count)),
    data_version: dataVersion,
    components,
  };
  return isLobbyItem(item) ? null : item;
}

export function parseVanillaNbtPlayerDat(filePath: string, legacyUuid: string): SurvivalSnapshot {
  const raw = fs.readFileSync(filePath);
  const { value: root } = parseNbtBuffer(raw);
  const dataVersion =
    typeof root.DataVersion === "number" ? root.DataVersion : DEFAULT_DATA_VERSION;

  const inventory: CanonicalItemStack[] = [];
  const armorFromInv: CanonicalItemStack[] = [];
  let offhand: CanonicalItemStack | null = null;

  const invList = Array.isArray(root.Inventory) ? root.Inventory : [];
  for (const entry of invList) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const compound = entry as NbtCompound;
    const rawSlot = typeof compound.Slot === "number" ? compound.Slot : 0;
    const item = parseNbtItem(compound, rawSlot, dataVersion);
    if (!item) {
      continue;
    }
    if (rawSlot >= 0 && rawSlot <= 35) {
      inventory.push(item);
    } else if (rawSlot >= 100 && rawSlot <= 103) {
      armorFromInv.push({ ...item, slot: rawSlot - 100 });
    } else if (rawSlot === -106) {
      offhand = { ...item, slot: 0 };
    }
  }

  // Paper 1.21+/26.3 equipment compound (feet, legs, chest, head, offhand)
  const equipment =
    root.equipment && typeof root.equipment === "object"
      ? (root.equipment as Record<string, NbtCompound>)
      : null;
  const armor: CanonicalItemStack[] = [...armorFromInv];
  if (equipment) {
    const order = ["feet", "legs", "chest", "head"];
    for (let i = 0; i < order.length; i += 1) {
      const piece = equipment[order[i]];
      if (piece && typeof piece === "object") {
        const parsed = parseNbtItem(piece, i, dataVersion);
        if (parsed && !armor.some((a) => a.slot === i)) {
          armor.push(parsed);
        }
      }
    }
    if (!offhand && equipment.offhand && typeof equipment.offhand === "object") {
      offhand = parseNbtItem(equipment.offhand, 0, dataVersion);
    }
  }

  const enderChest: CanonicalItemStack[] = [];
  const enderList = Array.isArray(root.EnderItems) ? root.EnderItems : [];
  for (const entry of enderList) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const item = parseNbtItem(entry as NbtCompound, 0, dataVersion);
    if (item) {
      enderChest.push(item);
    }
  }

  const xpLevel = typeof root.XpLevel === "number" ? Math.trunc(root.XpLevel) : 0;
  const xpProgress = typeof root.XpP === "number" ? root.XpP : 0;
  const health = typeof root.Health === "number" ? root.Health : 20;
  const foodLevel = typeof root.foodLevel === "number" ? Math.trunc(root.foodLevel) : 20;

  const partial: Omit<SurvivalSnapshot, "contentHash"> = {
    source: "vanilla_nbt_dat",
    sourcePath: filePath,
    legacyUuid,
    dataVersion,
    inventory,
    armor,
    offhand,
    enderChest,
    xpLevel,
    xpProgress,
    health,
    foodLevel,
  };

  return {
    ...partial,
    contentHash: computeContentHash(partial),
  };
}

function findImportedJsonForUuid(importedDir: string, legacyUuid: string): string | null {
  if (!fs.existsSync(importedDir)) {
    return null;
  }
  const target = legacyUuid.toLowerCase();
  const direct = path.join(importedDir, `${target}.json`);
  if (fs.existsSync(direct)) {
    return direct;
  }
  for (const file of fs.readdirSync(importedDir)) {
    if (!file.endsWith(".json")) {
      continue;
    }
    const full = path.join(importedDir, file);
    try {
      const parsed = JSON.parse(fs.readFileSync(full, "utf8")) as Record<string, unknown>;
      const oldUuid = typeof parsed.old_uuid === "string" ? parsed.old_uuid.toLowerCase() : "";
      const offlineUuid =
        typeof parsed.offline_uuid === "string" ? parsed.offline_uuid.toLowerCase() : "";
      if (oldUuid === target || offlineUuid === target) {
        return full;
      }
    } catch {
      // skip malformed import file
    }
  }
  return null;
}

export function isSnapshotEmpty(snapshot: SurvivalSnapshot): boolean {
  return (
    snapshot.inventory.length === 0 &&
    snapshot.armor.length === 0 &&
    snapshot.offhand === null &&
    snapshot.enderChest.length === 0 &&
    snapshot.xpLevel === 0
  );
}

/**
 * Loads survival inventory + ender chest following the strict Fpixel2 fallback chain:
 *   1. plugins/FPixelCore/survival_data/<uuid>.yml
 *   2. plugins/FPixelCore/survival_data/<uuid>.yml.bak
 *   3. survival_data_seed/<uuid>.yml
 *   4. plugins/FPixelCore/survival_data/imported/*.json
 *   5. world/players/data/<uuid>.dat (strict 36-char UUID filename; skips lobby-only dumps if empty)
 */
export function parseSurvivalProfile(serverDir: string, legacyUuid: string): SurvivalSnapshot | null {
  const uuid = legacyUuid.toLowerCase();
  const survivalDir = path.join(serverDir, "plugins", "FPixelCore", "survival_data");

  const yamlCandidates: Array<{ file: string; source: SurvivalSourceKind }> = [
    { file: path.join(survivalDir, `${uuid}.yml`), source: "survival_data_yml" },
    { file: path.join(survivalDir, `${uuid}.yml.bak`), source: "survival_data_bak" },
    { file: path.join(serverDir, "survival_data_seed", `${uuid}.yml`), source: "survival_data_seed" },
  ];

  let emptyFallback: SurvivalSnapshot | null = null;

  for (const candidate of yamlCandidates) {
    if (!fs.existsSync(candidate.file)) {
      continue;
    }
    const snapshot = parseBukkitSurvivalYaml(candidate.file, uuid, candidate.source);
    if (!isSnapshotEmpty(snapshot)) {
      return snapshot;
    }
    emptyFallback ??= snapshot;
  }

  const importedFile = findImportedJsonForUuid(path.join(survivalDir, "imported"), uuid);
  if (importedFile) {
    const snapshot = parseImportedJson(importedFile, uuid);
    if (!isSnapshotEmpty(snapshot)) {
      return snapshot;
    }
    emptyFallback ??= snapshot;
  }

  const datName = `${uuid}.dat`;
  const datFile = path.join(serverDir, "world", "players", "data", datName);
  if (STRICT_UUID_DAT_RE.test(datName) && fs.existsSync(datFile)) {
    const snapshot = parseVanillaNbtPlayerDat(datFile, uuid);
    if (!isSnapshotEmpty(snapshot)) {
      return snapshot;
    }
    emptyFallback ??= snapshot;
  }

  return emptyFallback;
}
