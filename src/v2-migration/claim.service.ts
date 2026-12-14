import crypto from "node:crypto";
import { formatAjvErrors, type ContractValidators } from "../contracts/loader.js";
import type {
  LegacyClientType,
  LegacySource,
  LinkedClient,
} from "../contracts/types.js";
import type { DatabasePool } from "../db/mariadb.js";
import { HttpError } from "../modules/auth/auth.service.js";

export interface ClaimLegacyClientInput {
  fpixel_uuid?: unknown;
  client_type?: unknown;
  legacy_uuid?: unknown;
  external_username?: unknown;
  legacy_source?: unknown;
}

interface LinkedClientRow {
  id: string;
  fpixel_uuid: string;
  client_type: LegacyClientType;
  legacy_uuid: string;
  external_username: string | null;
  legacy_source: LegacySource;
  claimed_at: Date | string;
}

export interface BulkClaimResult {
  claimed: LinkedClient[];
  conflicts: Array<{
    index: number;
    error: string;
    message: string;
    details?: unknown;
  }>;
  errors: Array<{
    index: number;
    error: string;
    message: string;
    details?: unknown;
  }>;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

const UNDASHED_UUID_RE = /^[0-9a-f]{32}$/;
const FLOODGATE_DASHED_UUID_RE =
  /^00000000-0000-0000-([0-9a-fA-F]{4})-([0-9a-fA-F]{12})$/;
const FLOODGATE_UNDASHED_UUID_RE = /^0000000000000000([0-9a-fA-F]{16})$/;

/**
 * Normalizes a legacy Java UUID (32-hex or dashed -> lowercase hyphenated UUID)
 * or Bedrock Floodgate UUID / Xbox XUID (-> canonical decimal XUID).
 */
export function normalizeLegacyIdentifier(clientType: string, rawLegacyUuid: string): string {
  const trimmed = rawLegacyUuid.trim();
  if (clientType === "java") {
    const lower = trimmed.toLowerCase();
    if (UNDASHED_UUID_RE.test(lower)) {
      return `${lower.slice(0, 8)}-${lower.slice(8, 12)}-${lower.slice(12, 16)}-${lower.slice(16, 20)}-${lower.slice(20)}`;
    }
    return lower;
  }

  if (clientType === "bedrock") {
    const dashedMatch = FLOODGATE_DASHED_UUID_RE.exec(trimmed);
    const undashedMatch = dashedMatch ? null : FLOODGATE_UNDASHED_UUID_RE.exec(trimmed);
    const low16Hex = dashedMatch
      ? `${dashedMatch[1]}${dashedMatch[2]}`
      : undashedMatch
        ? undashedMatch[1]
        : null;

    if (low16Hex !== null) {
      const xuid = BigInt(`0x${low16Hex}`);
      return xuid > 0n ? xuid.toString(10) : trimmed;
    }
  }

  return trimmed;
}

export class V2ClaimService {
  constructor(
    private readonly db: DatabasePool,
    private readonly validators: ContractValidators,
  ) {}

  async claimLegacyClient(rawInput: ClaimLegacyClientInput): Promise<LinkedClient> {
    const fpixelUuid =
      typeof rawInput.fpixel_uuid === "string" ? rawInput.fpixel_uuid.trim().toLowerCase() : "";
    const clientType =
      typeof rawInput.client_type === "string" ? rawInput.client_type.trim().toLowerCase() : "";
    const rawLegacyUuid =
      typeof rawInput.legacy_uuid === "string" ? rawInput.legacy_uuid.trim() : "";
    const normalizedLegacyUuid = normalizeLegacyIdentifier(clientType, rawLegacyUuid);
    const externalUsername =
      typeof rawInput.external_username === "string" ? rawInput.external_username.trim() : "";
    const legacySource =
      typeof rawInput.legacy_source === "string"
        ? rawInput.legacy_source.trim()
        : "fpixel_v2";

    const now = new Date();
    const nowIso = now.toISOString();
    const linkId = crypto.randomUUID();

    const candidate: LinkedClient = {
      link_id: linkId,
      fpixel_uuid: fpixelUuid,
      client_type: clientType as LegacyClientType,
      external_id: normalizedLegacyUuid,
      external_username: externalUsername,
      legacy_source: legacySource as LegacySource,
      created_at: nowIso,
      verified_at: nowIso,
    };

    if (!this.validators.validateLinkedClient(candidate)) {
      throw new HttpError(
        400,
        "VALIDATION_ERROR",
        "Claim payload does not conform to LinkedClient v0.1.0 schema",
        formatAjvErrors(this.validators.validateLinkedClient.errors),
      );
    }

    const [accountRows] = await this.db.query<{ fpixel_uuid: string; username: string }>(
      "SELECT fpixel_uuid, username FROM fpixel_accounts WHERE fpixel_uuid = ? LIMIT 1",
      [candidate.fpixel_uuid],
    );
    if (accountRows.length === 0) {
      throw new HttpError(
        404,
        "ACCOUNT_NOT_FOUND",
        "Target fpixel_uuid does not exist in fpixel_accounts",
      );
    }

    const [existingRows] = await this.db.query<LinkedClientRow>(
      `SELECT id, fpixel_uuid, client_type, legacy_uuid, external_username, legacy_source, claimed_at
       FROM linked_clients
       WHERE client_type = ? AND legacy_uuid = ?
       LIMIT 1`,
      [candidate.client_type, candidate.external_id],
    );

    const existing = existingRows[0];
    if (existing) {
      if (existing.fpixel_uuid === candidate.fpixel_uuid) {
        throw new HttpError(
          409,
          "ALREADY_CLAIMED_BY_ACCOUNT",
          "This legacy client is already linked to this fpixel_uuid",
          {
            link_id: existing.id,
            claimed_at: toIso(existing.claimed_at),
          },
        );
      }
      throw new HttpError(
        409,
        "LEGACY_CLIENT_ALREADY_CLAIMED",
        "This legacy client has already been claimed by another FPixel account",
      );
    }

    try {
      await this.db.execute(
        `INSERT INTO linked_clients (id, fpixel_uuid, client_type, legacy_uuid, external_username, legacy_source, claimed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          candidate.link_id,
          candidate.fpixel_uuid,
          candidate.client_type,
          candidate.external_id,
          candidate.external_username,
          candidate.legacy_source,
          now,
        ],
      );
    } catch (err) {
      const mysqlErr = err as { code?: string };
      if (mysqlErr?.code === "ER_DUP_ENTRY") {
        throw new HttpError(
          409,
          "LEGACY_CLIENT_ALREADY_CLAIMED",
          "This legacy client has already been claimed",
        );
      }
      throw err;
    }

    return candidate;
  }

  async claimBulk(claims: unknown): Promise<BulkClaimResult> {
    if (!Array.isArray(claims) || claims.length === 0 || claims.length > 500) {
      throw new HttpError(
        400,
        "INVALID_BULK_REQUEST",
        "claims must be a non-empty array of at most 500 items",
      );
    }

    const result: BulkClaimResult = {
      claimed: [],
      conflicts: [],
      errors: [],
    };

    for (let index = 0; index < claims.length; index += 1) {
      const item = (claims[index] ?? {}) as ClaimLegacyClientInput;
      try {
        const linked = await this.claimLegacyClient(item);
        result.claimed.push(linked);
      } catch (err) {
        if (err instanceof HttpError) {
          const entry = {
            index,
            error: err.code,
            message: err.message,
            ...(err.details ? { details: err.details } : {}),
          };
          if (err.statusCode === 409) {
            result.conflicts.push(entry);
          } else {
            result.errors.push(entry);
          }
        } else {
          throw err;
        }
      }
    }

    return result;
  }
}
