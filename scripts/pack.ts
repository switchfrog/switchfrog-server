// Pack the reviewed runtime and declarations, then test the archive as a new consumer.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import source from "../package.json" with { type: "json" };

const root = resolve(import.meta.dirname, "..");
const manifestPath = join(root, "release-manifest.json");
const [target, ...extra] = process.argv.slice(2);
if (!target || extra.length || (target.startsWith("-") && target !== "--write")) {
  throw new Error("Use pnpm pack:release <output-directory> to build the Server SDK archive.");
}

const { name, version } = source;
assert.equal(name, "@switchfrog/server");
assert.match(version, /^2\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
assert.deepEqual(source.repository, {
  type: "git",
  url: "git+https://github.com/switchfrog/switchfrog-server.git",
});
assert.deepEqual(source.publishConfig, { access: "public", provenance: true });
assert.deepEqual(source.engines, { node: ">=22" });
assert.deepEqual(source.files, [
  "dist/index.js",
  "dist/index.d.ts",
  "dist/contracts.d.ts",
  "dist/session-id.js",
]);

// Allowlist metadata so npm never runs development scripts when installing the client.
const fields = [
  "name",
  "version",
  "description",
  "author",
  "license",
  "homepage",
  "keywords",
  "type",
  "sideEffects",
  "main",
  "types",
  "exports",
  "engines",
  "publishConfig",
  "files",
  "repository",
  "bugs",
] as const;
const published = Object.fromEntries(fields.map((key) => [key, source[key]]));
const paths = ["LICENSE", "README.md", ...source.files, "package.json"].sort();
const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
const npm = (cwd: string, ...args: string[]) =>
  execFileSync("npm", [...args, "--offline", "--ignore-scripts"], { cwd, encoding: "utf8" });

function testInstall(cwd: string, archive: string) {
  mkdirSync(cwd);
  writeFileSync(join(cwd, "package.json"), json({ private: true, type: "module" }));
  npm(cwd, "install", "--no-audit", "--no-fund", archive);
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `
    import assert from "node:assert/strict";
    import { createRequire } from "node:module";
    import * as sdk from "@switchfrog/server";
    assert.deepEqual(Object.keys(sdk), ["Switchfrog"]);
    assert.equal(createRequire(import.meta.url)("@switchfrog/server").Switchfrog, sdk.Switchfrog);
    const client = new sdk.Switchfrog({ secretKey: "sf_sk_example" });
    assert.deepEqual(await client.getAssessment(null), { status: "missing" });
  `,
    ],
    { cwd, stdio: "inherit" },
  );
  writeFileSync(
    join(cwd, "consumer.mts"),
    `
    import { Switchfrog } from "@switchfrog/server";
    const sdk = new Switchfrog({ secretKey: "sf_sk_example" });
    const result = await sdk.getAssessment(new Request("https://example.test"));
    if (result.status === "ready") {
      const peak: number = result.assessment.scores.automation.peak.value;
      void peak;
    }
  `,
  );
  execFileSync("tsc", ["--strict", "--noEmit", "--module", "NodeNext", "consumer.mts"], {
    cwd,
    stdio: "inherit",
  });
}

execFileSync("pnpm", ["build"], { cwd: root, stdio: "inherit" });
const temp = mkdtempSync(join(tmpdir(), "server-pack-"));
try {
  const stage = join(temp, "stage");
  mkdirSync(join(stage, "dist"), { recursive: true });
  for (const path of paths) {
    if (path === "package.json") writeFileSync(join(stage, path), json(published));
    else {
      const file = join(root, path);
      assert.ok(lstatSync(file).isFile(), "Only regular files can enter the archive");
      copyFileSync(file, join(stage, path));
    }
  }
  const [record] = JSON.parse(npm(stage, "pack", "--json", "--pack-destination", temp));
  const filename = `switchfrog-server-${version}.tgz`;
  assert.equal(record.filename, filename);
  const archive = join(temp, filename);
  const entries = execFileSync("tar", ["-tzf", archive], { encoding: "utf8" });
  assert.deepEqual(
    entries.trimEnd().split("\n").sort(),
    paths.map((path) => "package/" + path),
  );
  const files = Object.fromEntries(
    paths.map((path) => {
      const bytes = execFileSync("tar", ["-xOzf", archive, "package/" + path]);
      assert.deepEqual(bytes, readFileSync(join(stage, path)));
      return [path, createHash("sha256").update(bytes).digest("hex")];
    }),
  );
  const integrity = "sha512-" + createHash("sha512").update(readFileSync(archive)).digest("base64");
  assert.equal(record.integrity, integrity);
  const manifest = { name, version, files, integrity };
  if (target !== "--write")
    assert.deepEqual(
      manifest,
      JSON.parse(readFileSync(manifestPath, "utf8")),
      "Review the package changes and run pnpm manifest:write.",
    );
  testInstall(join(temp, "consumer"), archive);
  if (target === "--write") writeFileSync(manifestPath, json(manifest));
  else {
    mkdirSync(target, { recursive: true });
    copyFileSync(archive, join(target, filename));
    console.log(JSON.stringify({ filename: resolve(target, filename), integrity }));
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
