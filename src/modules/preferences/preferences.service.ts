import { formatAjvErrors, type ContractValidators } from "../../contracts/loader.js";
import type { UserPreferences } from "../../contracts/types.js";
import type { DatabasePool } from "../../db/mariadb.js";
import { HttpError } from "../auth/auth.service.js";

interface UserPreferencesRow {
  fpixel_uuid: string;
  device_id: string;
  schema_version: string;
  preferences_json: string;
  updated_at: Date | string;
}

function toMs(value: Date | string): number {
  return value instanceof Date ? value.getTime() : Date.parse(value);
}

export class PreferencesService {
  constructor(
    private readonly db: DatabasePool,
    private readonly validators: ContractValidators,
  ) {}

  async getPreferences(fpixelUuid: string, deviceId?: string): Promise<UserPreferences | null> {
    const trimmedDevice = deviceId?.trim();

    const [rows] = trimmedDevice
      ? await this.db.query<UserPreferencesRow>(
          `SELECT fpixel_uuid, device_id, schema_version, preferences_json, updated_at
           FROM user_preferences
           WHERE fpixel_uuid = ? AND device_id = ?
           LIMIT 1`,
          [fpixelUuid, trimmedDevice],
        )
      : await this.db.query<UserPreferencesRow>(
          `SELECT fpixel_uuid, device_id, schema_version, preferences_json, updated_at
           FROM user_preferences
           WHERE fpixel_uuid = ?
           ORDER BY updated_at DESC
           LIMIT 1`,
          [fpixelUuid],
        );

    const row = rows[0];
    if (!row) {
      return null;
    }

    return JSON.parse(row.preferences_json) as UserPreferences;
  }

  async putPreferences(
    authenticatedUuid: string,
    payload: unknown,
  ): Promise<UserPreferences> {
    if (!this.validators.validateUserPreferences(payload)) {
      throw new HttpError(
        400,
        "VALIDATION_ERROR",
        "Payload does not conform to UserPreferences v0.1.0 schema",
        formatAjvErrors(this.validators.validateUserPreferences.errors),
      );
    }

    const prefs = payload as UserPreferences;
    if (prefs.fpixel_uuid !== authenticatedUuid) {
      throw new HttpError(
        403,
        "FORBIDDEN",
        "fpixel_uuid in payload does not match authenticated account",
      );
    }

    const incomingMs = Date.parse(prefs.updated_at);
    if (!Number.isFinite(incomingMs)) {
      throw new HttpError(400, "INVALID_TIMESTAMP", "updated_at must be a valid ISO-8601 timestamp");
    }

    const deviceId = prefs.device_specific.device_id;
    const [existingRows] = await this.db.query<UserPreferencesRow>(
      `SELECT fpixel_uuid, device_id, schema_version, preferences_json, updated_at
       FROM user_preferences
       WHERE fpixel_uuid = ? AND device_id = ?
       LIMIT 1`,
      [authenticatedUuid, deviceId],
    );

    const existing = existingRows[0];
    if (existing) {
      const existingMs = toMs(existing.updated_at);
      if (incomingMs < existingMs) {
        const serverPrefs = JSON.parse(existing.preferences_json) as UserPreferences;
        throw new HttpError(
          409,
          "PREFERENCES_CONFLICT",
          "Incoming updated_at is older than the stored server version",
          {
            server_updated_at: serverPrefs.updated_at,
            server_preferences: serverPrefs,
          },
        );
      }
    }

    const updatedAtDate = new Date(incomingMs);
    const serialized = JSON.stringify(prefs);

    await this.db.execute(
      `INSERT INTO user_preferences (fpixel_uuid, device_id, schema_version, preferences_json, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         schema_version = VALUES(schema_version),
         preferences_json = VALUES(preferences_json),
         updated_at = VALUES(updated_at)`,
      [authenticatedUuid, deviceId, prefs.schema_version, serialized, updatedAtDate],
    );

    return prefs;
  }
}
