const fs = require("fs");
const path = require("path");

function patchFile(filePath, patchers) {
  if (!fs.existsSync(filePath)) {
    return { filePath, status: "missing" };
  }

  const original = fs.readFileSync(filePath, "utf8");
  let updated = original;

  for (const patcher of patchers) {
    updated = patcher(updated);
  }

  if (updated === original) {
    return { filePath, status: "unchanged" };
  }

  fs.writeFileSync(filePath, updated, "utf8");
  return { filePath, status: "patched" };
}

function replaceOnceOrThrow(haystack, needle, replacement, label) {
  const idx = haystack.indexOf(needle);
  if (idx === -1) {
    if (haystack.includes(replacement)) return haystack;
    throw new Error(`Patch failed (${label}): pattern not found`);
  }
  return haystack.replace(needle, replacement);
}

function main() {
  const root = process.cwd();

  const createSabrPath = path.join(
    root,
    "node_modules",
    "discord-player-youtube",
    "dist",
    "internal",
    "createSabr.js",
  );

  const youtubeExtractorPath = path.join(
    root,
    "node_modules",
    "discord-player-youtube",
    "dist",
    "YouTubeExtractor.js",
  );

  const results = [];

  results.push(
    patchFile(createSabrPath, [
      (content) =>
        replaceOnceOrThrow(
          content,
          `    let accountInfo = null;\n    try {\n        accountInfo = await innertube.account.getInfo();\n    }\n    catch (error) {\n        throw error;\n    }\n`,
          `    let accountInfo = null;\n    try {\n        accountInfo = await innertube.account.getInfo();\n    }\n    catch (error) {\n        // Not signed in. Fall back to visitorData.\n        accountInfo = null;\n    }\n`,
          "createSabr unauthenticated fallback",
        ),
    ]),
  );

  results.push(
    patchFile(youtubeExtractorPath, [
      (content) =>
        replaceOnceOrThrow(
          content,
          `    async validate(query, type) {\n        if (typeof query !== \"string\")\n            return false;\n        return true;\n    }\n`,
          `    async validate(query, type) {\n        if (typeof query !== \"string\")\n            return false;\n        // Accept plain text searches, but avoid hijacking non-YouTube URLs.\n        try {\n            const url = new URL(query);\n            const host = url.hostname.replace(/^www\\./, \"\").toLowerCase();\n            return (host === \"youtube.com\" ||\n                host === \"m.youtube.com\" ||\n                host === \"music.youtube.com\" ||\n                host === \"youtu.be\");\n        }\n        catch {\n            return true;\n        }\n    }\n`,
          "validate should only match YouTube URLs",
        ),
    ]),
  );

  const patched = results.filter((r) => r.status === "patched").length;
  const missing = results.filter((r) => r.status === "missing").length;
  const unchanged = results.filter((r) => r.status === "unchanged").length;

  if (missing === results.length) {
    console.log("[postinstall] discord-player-youtube not installed; skipping patch");
    return;
  }

  console.log(
    `[postinstall] discord-player-youtube patch: patched=${patched} unchanged=${unchanged} missing=${missing}`,
  );
}

try {
  main();
} catch (error) {
  console.error("[postinstall] Failed to patch discord-player-youtube:", error);
  process.exit(1);
}

