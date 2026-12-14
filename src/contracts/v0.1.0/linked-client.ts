import type { IsoDateTime, UUID } from "./common.js";

export type LegacyClientType = "java" | "bedrock";
export type LegacySource = "fpixel_v2" | "manual_link";

/**
 * Isolated legacy-migration bridge linking a Java or Bedrock identity
 * (e.g. from FPixel v2) to an FPixelAccount.
 */
export interface LinkedClient {
  link_id: UUID;
  fpixel_uuid: UUID;
  client_type: LegacyClientType;
  external_id: string;
  external_username: string;
  legacy_source: LegacySource;
  created_at: IsoDateTime;
  verified_at?: IsoDateTime | null;
}
