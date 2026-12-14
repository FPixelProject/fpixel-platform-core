import type { IsoDateTime, PlatformOS, UUID } from "./common.js";

export type TokenType = "Bearer";

/**
 * Authenticated FPixel v3 session token issued to a PC client device.
 */
export interface SessionToken {
  token_id: UUID;
  fpixel_uuid: UUID;
  token_type: TokenType;
  access_token: string;
  scopes: string[];
  device_id: string;
  os: PlatformOS;
  issued_at: IsoDateTime;
  expires_at: IsoDateTime;
  refresh_token_id?: UUID | null;
  revoked_at?: IsoDateTime | null;
}
