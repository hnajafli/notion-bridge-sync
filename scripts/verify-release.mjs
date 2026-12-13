// Checks the files a release needs and the rules of the Obsidian community directory.
import { existsSync, readFileSync, statSync } from "node:fs";
import assert from "node:assert/strict";

const read = (f) => readFileSync(f, "utf8");
const manifest = JSON.parse(read("manifest.json"));
const pkg = JSON.parse(read("package.json"));
const versions = JSON.parse(read("versions.json"));

assert.match(manifest.id, /^[a-z0-9-]+$/, "id: lowercase letters, digits and dashes");
assert.ok(!manifest.id.includes("obsidian") && !manifest.id.endsWith("plugin"), "id must not contain 'obsidian' or end with 'plugin'");
assert.ok(!/obsidian/i.test(manifest.name) && !/plugin$/i.test(manifest.name), "name must not contain 'Obsidian' or end with 'Plugin'");
assert.ok(!/obsidian/i.test(manifest.description), "description must not mention Obsidian");
assert.ok(manifest.description.length <= 250 && /[.?!)]$/.test(manifest.description), "description: at most 250 characters, ends with a period");
assert.match(manifest.version, /^\d+\.\d+\.\d+$/, "version: x.y.z");
assert.equal(pkg.version, manifest.version, "package.json and manifest.json versions differ");
assert.equal(versions[manifest.version], manifest.minAppVersion, "versions.json needs an entry for this version");
assert.equal(typeof manifest.isDesktopOnly, "boolean");
assert.ok(read("LICENSE").includes("MIT License"));
for (const f of ["main.js", "manifest.json", "styles.css", "README.md", "LICENSE"]) {
	assert.ok(existsSync(f) && statSync(f).size > 0, `${f} is missing or empty`);
}
assert.ok(!existsSync("data.json"), "never publish personal settings (data.json)");
const main = read("main.js");
assert.ok(!/[A-Z]:[\\/]Users[\\/]/i.test(main), "main.js contains a personal Windows path");
assert.ok(!/ntn_[A-Za-z0-9]{20,}|secret_[A-Za-z0-9]{30,}/.test(main), "main.js contains something that looks like a Notion token");
const tag = process.argv[2];
if (tag) assert.equal(tag, manifest.version, `release tag ${tag} must equal manifest version ${manifest.version} (no "v" prefix)`);
console.log(`Release files verified for ${manifest.id} ${manifest.version}.`);
