import type { CanonicalItemStack } from "./types.js";

const COLOR_CODE_RE = /(?:§|&)[0-9a-fk-or]/gi;

function extractPlainText(node: unknown): string {
  if (typeof node === "string") {
    const trimmed = node.trim();
    if (
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("\"") && trimmed.endsWith("\""))
    ) {
      try {
        return extractPlainText(JSON.parse(trimmed));
      } catch {
        return trimmed.replace(COLOR_CODE_RE, "").trim();
      }
    }
    return trimmed.replace(COLOR_CODE_RE, "").trim();
  }
  if (Array.isArray(node)) {
    return node.map((part) => extractPlainText(part)).join("").trim();
  }
  if (node !== null && typeof node === "object") {
    const obj = node as Record<string, unknown>;
    const ownText = typeof obj.text === "string" ? obj.text : "";
    const extraText = Array.isArray(obj.extra) ? extractPlainText(obj.extra) : "";
    return `${ownText}${extraText}`.replace(COLOR_CODE_RE, "").trim();
  }
  return "";
}

function getCustomDisplayName(item: Pick<CanonicalItemStack, "components">): string {
  const components = item.components ?? {};
  const candidates = [
    components["minecraft:custom_name"],
    components["minecraft:item_name"],
    components["custom_name"],
    components["display-name"],
  ];

  for (const candidate of candidates) {
    if (candidate !== undefined && candidate !== null) {
      const plain = extractPlainText(candidate);
      if (plain.length > 0) {
        return plain;
      }
    }
  }
  return "";
}

/**
 * Matches FPixel v2's SurvivalProfileManager.isLobbyItem() filter so hub selector items
 * (Game Navigator compass, My Profile player head, Players dye, Quick Menu nether star)
 * are never imported into v3 survival inventories or vault batches.
 */
export function isLobbyItem(item: Pick<CanonicalItemStack, "item_id" | "components">): boolean {
  const id = item.item_id.toLowerCase();
  const displayName = getCustomDisplayName(item).toLowerCase();

  if (id === "minecraft:compass" && displayName.includes("game navigator")) {
    return true;
  }
  if (id === "minecraft:player_head" && displayName.includes("my profile")) {
    return true;
  }
  if (
    (id === "minecraft:lime_dye" || id === "minecraft:gray_dye") &&
    displayName.includes("players:")
  ) {
    return true;
  }
  if (id === "minecraft:nether_star" && displayName.includes("quick menu")) {
    return true;
  }
  return false;
}
