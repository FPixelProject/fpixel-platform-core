import type { CompactUUID } from "./common.js";

export interface YggdrasilProperty {
  name: string;
  value: string;
  signature?: string;
}

export type YggdrasilSkinModel = "default" | "slim";

export interface YggdrasilTextureAsset {
  url: string;
}

export interface YggdrasilSkinAsset extends YggdrasilTextureAsset {
  metadata?: {
    model: YggdrasilSkinModel;
  };
}

/**
 * Decoded JSON payload of the base64-encoded 'textures' property.
 */
export interface YggdrasilTexturesPayload {
  timestamp: number;
  profileId: CompactUUID;
  profileName: string;
  textures: {
    SKIN?: YggdrasilSkinAsset;
    CAPE?: YggdrasilTextureAsset;
  };
}

/**
 * FPixel-issued Yggdrasil-compatible profile payload for game session/skin
 * resolution without Mojang coupling.
 */
export interface YggdrasilProfile {
  /** Hyphen-stripped fpixel_uuid in 32-char lowercase hex. */
  id: CompactUUID;
  name: string;
  properties: YggdrasilProperty[];
  profileActions?: string[];
}
