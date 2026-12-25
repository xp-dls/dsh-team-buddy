import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const EN_CHANGELOG = path.join(ROOT, "docs", "changelog", "CHANGELOG.md");
const ZH_CHANGELOG = path.join(ROOT, "docs", "changelog", "CHANGELOG_zh.md");

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractVersionSection(filePath, version) {
  if (!fs.existsSync(filePath)) return "";
  const raw = fs.readFileSync(filePath, "utf8").replace(/\r\n/g, "\n");
  const lines = raw.split("\n");
  const headerPattern = new RegExp(
    `^##\\s+\\[?v?${escapeRegExp(version)}\\]?(?:\\s|$|[-–—(])`,
  );

  let startIndex = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (headerPattern.test(lines[i])) {
      startIndex = i + 1;
      break;
    }
  }
  if (startIndex === -1) return "";

  const collected = [];
  for (let i = startIndex; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^##\s+/.test(line)) break;
    if (/^\[[^\]]+\]:\s+https?:\/\//.test(line)) break;
    collected.push(line);
  }
  return collected.join("\n").trim();
}

function main() {
  const args = process.argv.slice(2);
  let versionArg = "";
  let outPath = "";

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--out" && i + 1 < args.length) {
      outPath = args[i + 1];
      i += 1;
    } else if (!arg.startsWith("-") && !versionArg) {
      versionArg = arg;
    } else {
      console.error(`Unknown argument: ${arg}`);
      process.exit(1);
    }
  }

  if (!versionArg) {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
    versionArg = pkg.version;
  }

  const version = versionArg.replace(/^v/, "").trim();
  const enSection = extractVersionSection(EN_CHANGELOG, version);
  const zhSection = extractVersionSection(ZH_CHANGELOG, version);

  const blocks = [];
  if (enSection) blocks.push(enSection);
  if (zhSection) {
    if (blocks.length > 0) {
      blocks.push("---\n\n## 简体中文\n\n" + zhSection);
    } else {
      blocks.push(zhSection);
    }
  }

  const combined = blocks.join("\n\n").trim();

  if (outPath) {
    if (combined) {
      fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
      fs.writeFileSync(outPath, `${combined}\n`, "utf8");
      console.log(
        `Extracted release notes for ${version} (en=${Boolean(enSection)}, zh=${Boolean(zhSection)}) -> ${outPath}`,
      );
    } else {
      if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
      console.warn(
        `No changelog entry found for ${version}; falling back to GitHub auto-generated release notes.`,
      );
    }
    return;
  }

  if (combined) {
    process.stdout.write(`${combined}\n`);
  } else {
    console.warn(`No changelog entry found for ${version}.`);
  }
}

main();
