import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const sourceContractsRoot = path.resolve(projectRoot, "../fpixel-contracts");

const versionFile = path.join(sourceContractsRoot, "VERSION");
if (!fs.existsSync(versionFile)) {
  console.error(`Source contracts not found at ${sourceContractsRoot}`);
  process.exit(1);
}

const version = fs.readFileSync(versionFile, "utf8").trim();
const sourceSchemasDir = path.join(sourceContractsRoot, "schemas", `v${version}`);
const sourceTsDir = path.join(sourceContractsRoot, "types", "ts");

const targetSchemasDir = path.join(projectRoot, "contracts", `v${version}`);
const targetTsDir = path.join(projectRoot, "src", "contracts", `v${version}`);

fs.mkdirSync(targetSchemasDir, { recursive: true });
fs.mkdirSync(targetTsDir, { recursive: true });

fs.copyFileSync(versionFile, path.join(projectRoot, "contracts", "VERSION"));

for (const entry of fs.readdirSync(sourceSchemasDir)) {
  if (entry.endsWith(".schema.json")) {
    fs.copyFileSync(
      path.join(sourceSchemasDir, entry),
      path.join(targetSchemasDir, entry),
    );
  }
}

for (const entry of fs.readdirSync(sourceTsDir)) {
  if (entry.endsWith(".ts")) {
    let content = fs.readFileSync(path.join(sourceTsDir, entry), "utf8");
    // Rewrite extensionless relative imports to .js for TypeScript NodeNext ESM compatibility
    content = content.replace(
      /(from\s+["']\.\/[^"']+)(["'])/g,
      (match, prefix, quote) =>
        prefix.endsWith(".js") ? match : `${prefix}.js${quote}`,
    );
    fs.writeFileSync(path.join(targetTsDir, entry), content, "utf8");
  }
}

console.log(`Synced fpixel-contracts v${version} into contracts/v${version} and src/contracts/v${version}`);
