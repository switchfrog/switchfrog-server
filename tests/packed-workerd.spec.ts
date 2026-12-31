// ABOUTME: Runs the packed Server SDK in workerd on both sides of the fetch cache compatibility date.
// ABOUTME: Uses a loopback HTTP API to check real fetch behavior and interrupted response bodies.
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { beforeAll, expect, it } from "vitest";

type ObservedRequest = readonly [
  method: string | undefined,
  url: string | undefined,
  cacheControl: string | undefined,
  token: string | string[] | undefined,
];

function parsePackedFilename(output: string): string {
  const parsed: unknown = JSON.parse(output.trimEnd().split("\n").at(-1) ?? "");
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    !("filename" in parsed) ||
    typeof parsed.filename !== "string"
  ) {
    throw new Error(`Unexpected pack:release output: ${output}`);
  }
  return parsed.filename;
}

let workerScript: string;

beforeAll(async () => {
  const directory = await mkdtemp(join(tmpdir(), "switchfrog-server-worker-"));
  try {
    const filename = parsePackedFilename(
      execFileSync("pnpm", ["pack:release", directory], {
        cwd: new URL("../", import.meta.url),
        encoding: "utf8",
        env: {
          ...process.env,
          COREPACK_ENABLE_NETWORK: "0",
          npm_config_offline: "true",
          PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN: "false",
        },
      }),
    );
    execFileSync("tar", ["-xzf", filename, "-C", directory]);
    const scope = join(directory, "node_modules", "@switchfrog");
    await mkdir(scope, { recursive: true });
    await rename(join(directory, "package"), join(scope, "server"));
    const entry = join(directory, "worker.ts");
    await copyFile(new URL("./fixtures/packed-worker.ts", import.meta.url), entry);
    const { outputFiles } = await build({
      absWorkingDir: directory,
      entryPoints: [entry],
      bundle: true,
      format: "esm",
      write: false,
    });
    const compiled = outputFiles[0];
    if (!compiled) throw new Error("Expected bundled worker script output.");
    workerScript = compiled.text;
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
}, 30_000);

async function roundTrip(
  compatibilityDate: string,
  respond: (response: ServerResponse) => void,
): Promise<{ result: unknown; requests: ObservedRequest[] }> {
  const requests: ObservedRequest[] = [];
  const api = createServer((request, response) => {
    request.resume();
    requests.push([
      request.method,
      request.url,
      request.headers["cache-control"],
      request.headers["switchfrog-session-token"],
    ]);
    response.setHeader("Content-Type", "application/json");
    respond(response);
  });
  const listening = once(api, "listening");
  api.listen(0, "127.0.0.1");
  await listening;
  let runtime: Miniflare | undefined;
  try {
    const address = api.address();
    if (!address || typeof address === "string") {
      throw new Error("Expected loopback TCP server address.");
    }
    runtime = new Miniflare(
      convertV4MiniflareOptions({
        name: "switchfrog-server-sdk",
        compatibilityDate,
        modules: true,
        script: workerScript,
        host: "127.0.0.1",
        cf: false,
        telemetry: { enabled: false },
        bindings: { API_URL: `http://127.0.0.1:${address.port}` },
      }),
    );
    const response = await runtime.dispatchFetch("http://127.0.0.1/", {
      headers: { "Switchfrog-Session-Token": "fixture-token" },
    });
    expect(response.status).toBe(200);
    return { result: await response.json(), requests };
  } finally {
    try {
      await runtime?.dispose();
    } finally {
      const closed = once(api, "close");
      api.close();
      await closed;
    }
  }
}

it.each([
  ["2024-11-10", undefined],
  ["2024-11-11", "no-cache"],
  ["2024-11-12", "no-cache"],
] as const)(
  "uses the available request cache option in workerd on %s",
  async (compatibilityDate, cacheControl) => {
    const verified = { status: "verified", sessionId: "s_01h455vb4pex5vsknk084sn02q" };
    const { result, requests } = await roundTrip(compatibilityDate, (response) => {
      response.end(JSON.stringify(verified));
    });

    expect(result).toEqual(verified);
    expect(requests).toEqual([["POST", "/v2/identify", cacheControl, "fixture-token"]]);
  },
);

it("reports an interrupted HTTP response body as a network error", async () => {
  const { result, requests } = await roundTrip("2024-11-11", (response) => {
    response.setHeader("Content-Length", "128");
    response.write("{", () => {
      response.socket?.end();
    });
  });

  expect(result).toEqual({ status: "unavailable", error: "network_error" });
  expect(requests).toHaveLength(1);
});
