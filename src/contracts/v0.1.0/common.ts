export const CONTRACT_VERSION = "0.1.0" as const;

/** Canonical lowercase hyphenated UUID v4/v7 identifier. */
export type UUID = string;

/** 32-character lowercase hexadecimal UUID without hyphens (Yggdrasil wire format). */
export type CompactUUID = string;

/** RFC 3339 / ISO-8601 UTC timestamp string. */
export type IsoDateTime = string;

/** Semantic Versioning 2.0.0 string. */
export type SemVer = string;

/** Supported PC-only desktop operating systems. */
export type PlatformOS = "windows" | "macos" | "linux";
