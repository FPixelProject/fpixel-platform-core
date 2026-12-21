import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface PackageSubmitParams {
  mapId: string;
  revisionId: string | null;
  name: string;
  gamemode: string;
  ownerFpixelUuid: string;
  buildWorldId: string | null;
  markers: Record<string, number>;
}

export interface PackageSubmitResult {
  packagePath: string;
  sha256: string;
  committed: boolean;
  pushed: boolean;
  warning?: string;
}

export interface PromoteToLiveParams {
  mapId: string;
  secondaryMapId: string | null;
  newVersion: number;
  name: string;
  gamemode: string;
  ownerFpixelUuid: string;
}

export interface PromoteToLiveResult {
  livePackagePath: string;
  sha256: string | null;
  committed: boolean;
  pushed: boolean;
  warning?: string;
}

export interface DiscardSubmissionParams {
  mapId: string;
  secondaryMapId: string | null;
}

export interface DiscardSubmissionResult {
  committed: boolean;
  pushed: boolean;
  warning?: string;
}

export interface MapPackagePublisher {
  packageAndSubmit(params: PackageSubmitParams): Promise<PackageSubmitResult>;
  promoteToLive(params: PromoteToLiveParams): Promise<PromoteToLiveResult>;
  discardSubmission(params: DiscardSubmissionParams): Promise<DiscardSubmissionResult>;
  copySeedWorldIfNeeded(mapId: string, buildWorldId: string): boolean;
}

interface RegistryFile {
  schema_version: string;
  updated_at: string;
  maps: Record<
    string,
    {
      map_id: string;
      name: string;
      gamemode: string;
      owner_fpixel_uuid: string;
      pending?: {
        package_path: string;
        sha256: string;
        submitted_at: string;
      };
      pending_revision?: {
        secondary_map_id: string;
        package_path: string;
        sha256: string;
        submitted_at: string;
      };
      live?: {
        version: number;
        package_path: string;
        sha256: string | null;
        approved_at: string;
      };
    }
  >;
}

export interface GitMapPackagePublisherConfig {
  repoDir: string;
  cloudWorldsDir: string;
  autoPush: boolean;
}

function sha256File(filePath: string): string {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

function readRegistry(repoDir: string): RegistryFile {
  const registryPath = path.join(repoDir, "registry.json");
  if (!fs.existsSync(registryPath)) {
    return {
      schema_version: "1.0.0",
      updated_at: new Date().toISOString(),
      maps: {},
    };
  }
  const raw = JSON.parse(fs.readFileSync(registryPath, "utf8")) as Partial<RegistryFile>;
  return {
    schema_version: raw.schema_version ?? "1.0.0",
    updated_at: raw.updated_at ?? new Date().toISOString(),
    maps: raw.maps && typeof raw.maps === "object" ? raw.maps : {},
  };
}

function writeRegistry(repoDir: string, registry: RegistryFile): void {
  registry.updated_at = new Date().toISOString();
  fs.mkdirSync(repoDir, { recursive: true });
  fs.writeFileSync(
    path.join(repoDir, "registry.json"),
    `${JSON.stringify(registry, null, 2)}\n`,
    "utf8",
  );
}

function safeCopyDir(srcDir: string, destDir: string): void {
  fs.rmSync(destDir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(destDir), { recursive: true });
  fs.cpSync(srcDir, destDir, {
    recursive: true,
    filter: (src) => {
      const base = path.basename(src);
      return base !== "session.lock" && base !== "uid.dat";
    },
  });
}

export class GitMapPackagePublisher implements MapPackagePublisher {
  private readonly repoDir: string;
  private readonly cloudWorldsDir: string;
  private readonly autoPush: boolean;

  constructor(config: GitMapPackagePublisherConfig) {
    this.repoDir = config.repoDir;
    this.cloudWorldsDir = config.cloudWorldsDir;
    this.autoPush = config.autoPush;
  }

  copySeedWorldIfNeeded(mapId: string, buildWorldId: string): boolean {
    if (!this.cloudWorldsDir) {
      return false;
    }
    const buildDir = path.join(this.cloudWorldsDir, buildWorldId);
    const overworldDir = path.join(buildDir, "world", "dimensions", "minecraft", "overworld");
    if (fs.existsSync(path.join(overworldDir, "region"))) {
      return false;
    }
    const portedDir = path.join(this.cloudWorldsDir, "minigame-maps", mapId);
    if (!fs.existsSync(portedDir)) {
      return false;
    }
    try {
      fs.rmSync(overworldDir, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(overworldDir), { recursive: true });
      fs.cpSync(portedDir, overworldDir, {
        recursive: true,
        filter: (src) => {
          const base = path.basename(src);
          return base !== "session.lock" && base !== "uid.dat" && base !== "map_meta.json";
        },
      });
      const metaSrc = path.join(portedDir, "map_meta.json");
      if (fs.existsSync(metaSrc)) {
        fs.mkdirSync(buildDir, { recursive: true });
        fs.copyFileSync(metaSrc, path.join(buildDir, "map_meta.json"));
      }
      return true;
    } catch {
      return false;
    }
  }

  private async runGitCommitAndPush(commitMessage: string): Promise<{
    committed: boolean;
    pushed: boolean;
    warning?: string;
  }> {
    if (!fs.existsSync(path.join(this.repoDir, ".git"))) {
      return {
        committed: false,
        pushed: false,
        warning: `Git repository not initialized at ${this.repoDir}`,
      };
    }

    let committed = false;
    let pushed = false;
    let warning: string | undefined;

    try {
      await execFileAsync("git", ["add", "-A"], { cwd: this.repoDir });
      const { stdout: statusOut } = await execFileAsync("git", ["status", "--porcelain"], {
        cwd: this.repoDir,
      });
      if (statusOut.trim().length > 0) {
        await execFileAsync(
          "git",
          [
            "-c",
            "user.name=FPixel Platform",
            "-c",
            "user.email=platform@fpixel.local",
            "commit",
            "-m",
            commitMessage,
          ],
          { cwd: this.repoDir },
        );
        committed = true;
      }
    } catch (err) {
      warning = `Git commit failed: ${err instanceof Error ? err.message : String(err)}`;
      return { committed, pushed, warning };
    }

    if (this.autoPush && committed) {
      try {
        await execFileAsync("git", ["push", "origin", "main"], { cwd: this.repoDir });
        pushed = true;
      } catch (err) {
        warning = `Git push to origin/main deferred: ${err instanceof Error ? err.message : String(err)}`;
      }
    }

    return { committed, pushed, warning };
  }

  private resolveSourceWorldDir(mapId: string, buildWorldId: string | null): string | null {
    if (!this.cloudWorldsDir) {
      return null;
    }
    if (buildWorldId) {
      const overworldCandidate = path.join(
        this.cloudWorldsDir,
        buildWorldId,
        "world",
        "dimensions",
        "minecraft",
        "overworld",
      );
      if (fs.existsSync(overworldCandidate)) {
        return overworldCandidate;
      }
      const candidate = path.join(this.cloudWorldsDir, buildWorldId);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    const portedCandidate = path.join(this.cloudWorldsDir, "minigame-maps", mapId);
    if (fs.existsSync(portedCandidate)) {
      return portedCandidate;
    }
    return null;
  }

  async packageAndSubmit(params: PackageSubmitParams): Promise<PackageSubmitResult> {
    const relDir = params.revisionId
      ? path.posix.join("maps", params.mapId, "revisions", params.revisionId)
      : path.posix.join("maps", params.mapId, "pending");
    const absDir = path.join(this.repoDir, relDir);
    const packagePath = path.posix.join(relDir, "package.tar.gz");
    const absArchive = path.join(absDir, "package.tar.gz");
    const manifestPath = path.join(absDir, "manifest.json");
    const submittedAt = new Date().toISOString();

    fs.rmSync(absDir, { recursive: true, force: true });
    fs.mkdirSync(absDir, { recursive: true });

    const manifest: Record<string, unknown> = {
      map_id: params.mapId,
      revision_id: params.revisionId,
      name: params.name,
      gamemode: params.gamemode,
      owner_fpixel_uuid: params.ownerFpixelUuid,
      markers: params.markers,
      submitted_at: submittedAt,
    };
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

    const sourceWorldDir = this.resolveSourceWorldDir(params.mapId, params.buildWorldId);
    if (sourceWorldDir) {
      await execFileAsync("tar", [
        "-czf",
        absArchive,
        "--exclude=session.lock",
        "--exclude=uid.dat",
        "-C",
        sourceWorldDir,
        ".",
      ]);
    } else {
      await execFileAsync("tar", ["-czf", absArchive, "-C", absDir, "manifest.json"]);
    }

    const sha256 = sha256File(absArchive);
    manifest.sha256 = sha256;
    manifest.source_packaged = Boolean(sourceWorldDir);
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

    const registry = readRegistry(this.repoDir);
    const existing = registry.maps[params.mapId] ?? {
      map_id: params.mapId,
      name: params.name,
      gamemode: params.gamemode,
      owner_fpixel_uuid: params.ownerFpixelUuid,
    };
    existing.name = params.name;
    existing.gamemode = params.gamemode;
    existing.owner_fpixel_uuid = params.ownerFpixelUuid;

    if (params.revisionId) {
      existing.pending_revision = {
        secondary_map_id: params.revisionId,
        package_path: packagePath,
        sha256,
        submitted_at: submittedAt,
      };
    } else {
      existing.pending = {
        package_path: packagePath,
        sha256,
        submitted_at: submittedAt,
      };
    }
    registry.maps[params.mapId] = existing;
    writeRegistry(this.repoDir, registry);

    const commitMsg = params.revisionId
      ? `submit(update): ${params.name} (${params.mapId} rev ${params.revisionId.slice(0, 8)})`
      : `submit(new): ${params.name} (${params.mapId})`;
    const gitResult = await this.runGitCommitAndPush(commitMsg);

    return {
      packagePath,
      sha256,
      ...gitResult,
    };
  }

  async promoteToLive(params: PromoteToLiveParams): Promise<PromoteToLiveResult> {
    const mapRoot = path.join(this.repoDir, "maps", params.mapId);
    const srcRelDir = params.secondaryMapId
      ? path.posix.join("maps", params.mapId, "revisions", params.secondaryMapId)
      : path.posix.join("maps", params.mapId, "pending");
    const srcAbsDir = path.join(this.repoDir, srcRelDir);
    const liveRelDir = path.posix.join("maps", params.mapId, "live");
    const liveAbsDir = path.join(this.repoDir, liveRelDir);
    const livePackagePath = path.posix.join(liveRelDir, "package.tar.gz");

    let sha256: string | null = null;
    if (fs.existsSync(srcAbsDir)) {
      fs.rmSync(liveAbsDir, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(liveAbsDir), { recursive: true });
      fs.renameSync(srcAbsDir, liveAbsDir);

      // Clean up empty revisions/ dir if applicable
      const revisionsDir = path.join(mapRoot, "revisions");
      if (fs.existsSync(revisionsDir) && fs.readdirSync(revisionsDir).length === 0) {
        fs.rmSync(revisionsDir, { recursive: true, force: true });
      }

      const liveArchive = path.join(liveAbsDir, "package.tar.gz");
      if (fs.existsSync(liveArchive)) {
        sha256 = sha256File(liveArchive);
      }

      const manifestPath = path.join(liveAbsDir, "manifest.json");
      if (fs.existsSync(manifestPath)) {
        try {
          const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
          manifest.revision_id = null;
          manifest.live_version = params.newVersion;
          manifest.approved_at = new Date().toISOString();
          fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
        } catch {
          // leave manifest as-is if unreadable
        }
      }
    }

    const registry = readRegistry(this.repoDir);
    const existing = registry.maps[params.mapId] ?? {
      map_id: params.mapId,
      name: params.name,
      gamemode: params.gamemode,
      owner_fpixel_uuid: params.ownerFpixelUuid,
    };
    existing.name = params.name;
    existing.gamemode = params.gamemode;
    existing.owner_fpixel_uuid = params.ownerFpixelUuid;
    existing.live = {
      version: params.newVersion,
      package_path: livePackagePath,
      sha256,
      approved_at: new Date().toISOString(),
    };
    delete existing.pending;
    delete existing.pending_revision;
    registry.maps[params.mapId] = existing;
    writeRegistry(this.repoDir, registry);

    const commitMsg = params.secondaryMapId
      ? `approve(update): ${params.name} v${params.newVersion} (${params.mapId}, dropped rev ${params.secondaryMapId.slice(0, 8)})`
      : `approve(live): ${params.name} v${params.newVersion} (${params.mapId})`;
    const gitResult = await this.runGitCommitAndPush(commitMsg);

    return {
      livePackagePath,
      sha256,
      ...gitResult,
    };
  }

  async discardSubmission(params: DiscardSubmissionParams): Promise<DiscardSubmissionResult> {
    const targetRelDir = params.secondaryMapId
      ? path.posix.join("maps", params.mapId, "revisions", params.secondaryMapId)
      : path.posix.join("maps", params.mapId, "pending");
    const targetAbsDir = path.join(this.repoDir, targetRelDir);
    fs.rmSync(targetAbsDir, { recursive: true, force: true });

    const revisionsDir = path.join(this.repoDir, "maps", params.mapId, "revisions");
    if (fs.existsSync(revisionsDir) && fs.readdirSync(revisionsDir).length === 0) {
      fs.rmSync(revisionsDir, { recursive: true, force: true });
    }

    const registry = readRegistry(this.repoDir);
    const existing = registry.maps[params.mapId];
    if (existing) {
      if (params.secondaryMapId) {
        delete existing.pending_revision;
      } else {
        delete existing.pending;
      }
      if (!existing.live && !existing.pending && !existing.pending_revision) {
        delete registry.maps[params.mapId];
      }
      writeRegistry(this.repoDir, registry);
    }

    const commitMsg = params.secondaryMapId
      ? `reject(update): ${params.mapId} rev ${params.secondaryMapId.slice(0, 8)}`
      : `reject(submission): ${params.mapId}`;
    return this.runGitCommitAndPush(commitMsg);
  }
}
