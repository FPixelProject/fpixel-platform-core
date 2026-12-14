import type { IsoDateTime, PlatformOS, SemVer, UUID } from "./common.js";

/** Map of logical action IDs to bound key codes. */
export type KeybindsMap = Record<string, string>;

export interface MousePreferences {
  sensitivity: number;
  invert_y: boolean;
  raw_input: boolean;
  dpi_scale?: number;
}

/** Map of logical action IDs to controller button/axis identifiers. */
export type ControllerMappingsMap = Record<string, string>;

export interface ControllerPreferences {
  enabled: boolean;
  sensitivity: number;
  deadzone: number;
  invert_y: boolean;
  mappings: ControllerMappingsMap;
}

/**
 * Cross-device input preferences synced with the FPixel account.
 */
export interface AccountWidePreferences {
  keybinds: KeybindsMap;
  mouse: MousePreferences;
  controller: ControllerPreferences;
}

export type DisplayMode = "windowed" | "borderless" | "fullscreen";

export interface ResolutionPreferences {
  width: number;
  height: number;
  refresh_rate: number;
  display_mode: DisplayMode;
}

export type GpuRenderer = "auto" | "vulkan" | "metal" | "dx12" | "opengl";

export interface GpuPreferences {
  preferred_adapter: string | null;
  renderer: GpuRenderer;
  vsync: boolean;
}

/**
 * Hardware- and display-bound settings scoped to a single PC installation.
 */
export interface DeviceSpecificPreferences {
  device_id: string;
  device_name?: string;
  os: PlatformOS;
  resolution: ResolutionPreferences;
  gpu: GpuPreferences;
  /** Target frame rate cap (30..1000), or 0 for uncapped. */
  fps_limit: number;
}

/**
 * Player preferences strictly split into cross-device account_wide settings
 * and local device_specific settings.
 */
export interface UserPreferences {
  fpixel_uuid: UUID;
  schema_version: SemVer;
  updated_at: IsoDateTime;
  account_wide: AccountWidePreferences;
  device_specific: DeviceSpecificPreferences;
}
