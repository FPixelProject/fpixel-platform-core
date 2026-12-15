import crypto from "node:crypto";
import { HttpError } from "../auth/auth.service.js";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_PNG_BYTES = 65_536; // 64 KB
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

export interface ValidatedPng {
  buffer: Buffer;
  base64: string;
  sha256: string;
  width: number;
  height: number;
}

export function validatePngBase64(
  rawInput: unknown,
  kind: "skin" | "cape",
): ValidatedPng {
  if (typeof rawInput !== "string" || rawInput.trim().length === 0) {
    throw new HttpError(400, "INVALID_PNG", `${kind}_png_base64 must be a non-empty base64 string`);
  }

  let clean = rawInput.trim();
  const dataUrlPrefix = "data:image/png;base64,";
  if (clean.toLowerCase().startsWith(dataUrlPrefix)) {
    clean = clean.slice(dataUrlPrefix.length);
  }
  clean = clean.replace(/\s+/g, "");

  if (!BASE64_RE.test(clean) || clean.length % 4 !== 0) {
    throw new HttpError(400, "INVALID_PNG", `${kind}_png_base64 is not valid base64`);
  }

  const buffer = Buffer.from(clean, "base64");
  if (buffer.length < 24) {
    throw new HttpError(400, "INVALID_PNG", `${kind} PNG is too small or corrupted`);
  }
  if (buffer.length > MAX_PNG_BYTES) {
    throw new HttpError(
      400,
      "PNG_TOO_LARGE",
      `${kind} PNG exceeds maximum allowed size of ${MAX_PNG_BYTES} bytes`,
    );
  }

  if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new HttpError(400, "INVALID_PNG_HEADER", `${kind} payload does not have a valid PNG signature`);
  }

  const ihdrLength = buffer.readUInt32BE(8);
  const ihdrType = buffer.subarray(12, 16).toString("ascii");
  if (ihdrType !== "IHDR" || ihdrLength !== 13) {
    throw new HttpError(400, "INVALID_PNG_HEADER", `${kind} PNG missing valid IHDR chunk`);
  }

  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);

  if (kind === "skin") {
    if (width !== 64 || height !== 64) {
      throw new HttpError(
        400,
        "INVALID_SKIN_DIMENSIONS",
        `Skin PNG must be 64x64 pixels (received ${width}x${height})`,
      );
    }
  } else if (!(width === 64 && (height === 32 || height === 64))) {
    throw new HttpError(
      400,
      "INVALID_CAPE_DIMENSIONS",
      `Cape PNG must be 64x32 or 64x64 pixels (received ${width}x${height})`,
    );
  }

  const canonicalBase64 = buffer.toString("base64");
  const sha256 = crypto.createHash("sha256").update(buffer).digest("hex");

  return {
    buffer,
    base64: canonicalBase64,
    sha256,
    width,
    height,
  };
}

/**
 * Helper to synthesize a minimal valid PNG header + IHDR chunk (useful in unit tests).
 */
export function buildMinimalValidPng(width: number, height: number): Buffer {
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData.writeUInt8(8, 8); // bit depth
  ihdrData.writeUInt8(6, 9); // RGBA

  const ihdrChunk = Buffer.alloc(4 + 4 + 13 + 4);
  ihdrChunk.writeUInt32BE(13, 0);
  ihdrChunk.write("IHDR", 4, "ascii");
  ihdrData.copy(ihdrChunk, 8);
  // 4-byte placeholder CRC + minimal IEND chunk
  const iendChunk = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);

  return Buffer.concat([PNG_SIGNATURE, ihdrChunk, iendChunk]);
}
