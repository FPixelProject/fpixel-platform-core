import type { AppConfig } from "../../config/env.js";
import type { DatabasePool } from "../../db/mariadb.js";
import { HttpError } from "../auth/auth.service.js";
import { validatePngBase64 } from "./png-validator.js";

export type SkinModel = "classic" | "slim";

export interface PlayerSkinRow {
  fpixel_uuid: string;
  skin_model: SkinModel;
  skin_sha256: string;
  skin_png_base64: string;
  cape_sha256: string | null;
  cape_png_base64: string | null;
  updated_at: Date | string;
}

export interface SkinUploadResult {
  fpixel_uuid: string;
  skin_model: SkinModel;
  skin_sha256: string;
  skin_url: string;
  cape_sha256: string | null;
  cape_url: string | null;
  updated_at: string;
}

const SHA256_RE = /^[0-9a-f]{64}$/;

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

export class SkinsService {
  private readonly textureBaseUrl: string;

  constructor(
    private readonly db: DatabasePool,
    yggdrasilConfig: AppConfig["yggdrasil"],
  ) {
    this.textureBaseUrl = yggdrasilConfig.textureBaseUrl.replace(/\/+$/, "");
  }

  buildSkinUrl(sha256: string): string {
    return `${this.textureBaseUrl}/textures/skin/${sha256}.png`;
  }

  buildCapeUrl(sha256: string): string {
    return `${this.textureBaseUrl}/textures/cape/${sha256}.png`;
  }

  async uploadSkin(
    fpixelUuid: string,
    input: {
      skin_png_base64?: unknown;
      skin_model?: unknown;
      cape_png_base64?: unknown;
    },
  ): Promise<SkinUploadResult> {
    const rawModel =
      input.skin_model === undefined || input.skin_model === null
        ? "classic"
        : typeof input.skin_model === "string"
          ? input.skin_model.trim().toLowerCase()
          : "";
    if (rawModel !== "classic" && rawModel !== "slim") {
      throw new HttpError(400, "INVALID_SKIN_MODEL", "skin_model must be 'classic' or 'slim'");
    }
    const skinModel: SkinModel = rawModel;

    const validatedSkin = validatePngBase64(input.skin_png_base64, "skin");

    let capeSha256: string | null = null;
    let capeBase64: string | null = null;
    if (input.cape_png_base64 !== undefined && input.cape_png_base64 !== null) {
      const validatedCape = validatePngBase64(input.cape_png_base64, "cape");
      capeSha256 = validatedCape.sha256;
      capeBase64 = validatedCape.base64;
    }

    const now = new Date();
    await this.db.execute(
      `INSERT INTO player_skins
         (fpixel_uuid, skin_model, skin_sha256, skin_png_base64, cape_sha256, cape_png_base64, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         skin_model = VALUES(skin_model),
         skin_sha256 = VALUES(skin_sha256),
         skin_png_base64 = VALUES(skin_png_base64),
         cape_sha256 = VALUES(cape_sha256),
         cape_png_base64 = VALUES(cape_png_base64),
         updated_at = VALUES(updated_at)`,
      [
        fpixelUuid,
        skinModel,
        validatedSkin.sha256,
        validatedSkin.base64,
        capeSha256,
        capeBase64,
        now,
      ],
    );

    return {
      fpixel_uuid: fpixelUuid,
      skin_model: skinModel,
      skin_sha256: validatedSkin.sha256,
      skin_url: this.buildSkinUrl(validatedSkin.sha256),
      cape_sha256: capeSha256,
      cape_url: capeSha256 ? this.buildCapeUrl(capeSha256) : null,
      updated_at: toIso(now),
    };
  }

  async getSkinByUuid(fpixelUuid: string): Promise<PlayerSkinRow | null> {
    const [rows] = await this.db.query<PlayerSkinRow>(
      `SELECT fpixel_uuid, skin_model, skin_sha256, skin_png_base64, cape_sha256, cape_png_base64, updated_at
       FROM player_skins
       WHERE fpixel_uuid = ?
       LIMIT 1`,
      [fpixelUuid],
    );
    return rows[0] ?? null;
  }

  async getSkinPngByHash(sha256: string): Promise<Buffer | null> {
    if (!SHA256_RE.test(sha256)) {
      return null;
    }
    const [rows] = await this.db.query<{ skin_png_base64: string }>(
      "SELECT skin_png_base64 FROM player_skins WHERE skin_sha256 = ? LIMIT 1",
      [sha256],
    );
    const row = rows[0];
    return row ? Buffer.from(row.skin_png_base64, "base64") : null;
  }

  async getCapePngByHash(sha256: string): Promise<Buffer | null> {
    if (!SHA256_RE.test(sha256)) {
      return null;
    }
    const [rows] = await this.db.query<{ cape_png_base64: string | null }>(
      "SELECT cape_png_base64 FROM player_skins WHERE cape_sha256 = ? LIMIT 1",
      [sha256],
    );
    const row = rows[0];
    return row?.cape_png_base64 ? Buffer.from(row.cape_png_base64, "base64") : null;
  }
}
