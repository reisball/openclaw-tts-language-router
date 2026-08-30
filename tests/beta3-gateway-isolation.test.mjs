import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";
import { DatabaseSync } from "node:sqlite";
import { link, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  BETA3_COORDINATOR_ACQUIRE_SOURCE,
  BETA3_LIFECYCLE_RUNTIME_SOURCE,
  assertGatewayIsolationAudit,
  assertGatewayLifecycleArtifacts,
  isolateBeta3LifecycleRuntime
} from "../scripts/lib/beta3-host-contract.mjs";

const runtimeFunction = `function resolveStateLifecycleRuntimeDirectory() {\n\t${BETA3_LIFECYCLE_RUNTIME_SOURCE}\n}\n`;
const coordinatorSource = Buffer.from(`${runtimeFunction}// coordinator 😀\n`);
const sqliteSource = Buffer.from(`function acquire() {\n\t${BETA3_COORDINATOR_ACQUIRE_SOURCE}\n}\n`);
const workerSource = Buffer.from(`${runtimeFunction}${sqliteSource.toString("utf8")}// worker\n`);

function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function sourceContract(relativePath, bytes, patches) {
  return { relativePath, byteLength: bytes.byteLength, sha256: digest(bytes), patches };
}

async function withHostFixture(test) {
  const fixtureRoot = await mkdtemp(join(tmpdir(), "beta3-gateway-isolation-test-"));
  const workspace = join(fixtureRoot, "isolated");
  const hostRoot = join(workspace, "host");
  const lifecycleRuntime = join(workspace, "lifecycle-runtime");
  const coordinator = join(hostRoot, "dist", "state-database-coordinator-test.js");
  const sqlite = join(hostRoot, "dist", "node-sqlite-test.js");
  const worker = join(hostRoot, "dist", "worker", "worker.mjs");
  const provenance = [
    sourceContract("dist/state-database-coordinator-test.js", coordinatorSource, ["runtime"]),
    sourceContract("dist/node-sqlite-test.js", sqliteSource, ["proof"]),
    sourceContract("dist/worker/worker.mjs", workerSource, ["runtime", "proof"])
  ];
  await mkdir(join(hostRoot, "dist", "worker"), { recursive: true });
  await mkdir(lifecycleRuntime, { recursive: true });
  await writeFile(coordinator, coordinatorSource);
  await writeFile(sqlite, sqliteSource);
  await writeFile(worker, workerSource);
  try {
    await test({ fixtureRoot, workspace, hostRoot, lifecycleRuntime, coordinator, sqlite, worker, provenance });
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
}

async function withArtifactFixture(test) {
  const fixtureRoot = await mkdtemp(join(tmpdir(), "beta3-gateway-artifact-test-"));
  const workspace = join(fixtureRoot, "isolated");
  const lifecycleRuntime = join(workspace, "lifecycle-runtime");
  const lockDirectory = join(lifecycleRuntime, "openclaw-state-locks-1000");
  const databasePath = join(lockDirectory, "gateway-lifecycle.test.lock.sqlite");
  await mkdir(lockDirectory, { recursive: true });
  try {
    await test({ fixtureRoot, workspace, lifecycleRuntime, lockDirectory, databasePath });
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
}

function createValidLifecycleDatabase(databasePath) {
  const database = new DatabaseSync(databasePath);
  try {
    database.exec("CREATE TABLE openclaw_host_contract_lifecycle_proof (contract TEXT PRIMARY KEY, host_version TEXT NOT NULL, purpose TEXT NOT NULL) STRICT;");
    database.prepare("INSERT INTO openclaw_host_contract_lifecycle_proof (contract, host_version, purpose) VALUES (?, ?, ?)")
      .run("issue-4-beta3-host-contract", "2026.8.1-beta.3", "real-gateway-lifecycle-coordinator");
  } finally {
    database.close();
  }
}

describe("exact beta.3 Gateway lifecycle isolation", () => {
  it("patches every pinned installed-host target and restores byte-identical source", async () => {
    await withHostFixture(async ({ workspace, hostRoot, lifecycleRuntime, coordinator, sqlite, worker, provenance }) => {
      const originals = await Promise.all([coordinator, sqlite, worker].map((path) => readFile(path)));
      const isolation = isolateBeta3LifecycleRuntime({ workspace, hostRoot, lifecycleRuntime, provenance });

      expect((await readFile(coordinator, "utf8"))).toContain(`return ${JSON.stringify(lifecycleRuntime)};`);
      expect((await readFile(sqlite, "utf8"))).toContain("openclaw_host_contract_lifecycle_proof");
      expect((await readFile(worker, "utf8"))).toContain("openclaw_host_contract_lifecycle_proof");
      expect(() => assertGatewayIsolationAudit(isolation.records, {
        workspace,
        hostRoot,
        lifecycleRuntime,
        provenance
      })).not.toThrow();

      isolation.restore();
      const restored = await Promise.all([coordinator, sqlite, worker].map((path) => readFile(path)));
      expect(restored.map((bytes, index) => bytes.equals(originals[index]))).toEqual([true, true, true]);
    });
  });

  it("fails closed on lexical escape, arbitrary source drift, and non-UTF-8 source", async () => {
    await withHostFixture(async ({ fixtureRoot, workspace, hostRoot, lifecycleRuntime, coordinator, worker, provenance }) => {
      expect(() => isolateBeta3LifecycleRuntime({
        workspace,
        hostRoot,
        lifecycleRuntime: join(fixtureRoot, "outside"),
        provenance
      })).toThrow(/inside the isolated smoke directory/);
      await expect(readFile(coordinator)).resolves.toEqual(coordinatorSource);

      await writeFile(worker, Buffer.from(workerSource).fill(0x78, 0, 1));
      expect(() => isolateBeta3LifecycleRuntime({ workspace, hostRoot, lifecycleRuntime, provenance }))
        .toThrow(/SHA-256 provenance drifted/);
      await expect(readFile(coordinator)).resolves.toEqual(coordinatorSource);

      const invalidBytes = Buffer.from(workerSource);
      invalidBytes[0] = 0xff;
      await writeFile(worker, invalidBytes);
      const invalidProvenance = provenance.map((entry) => entry.relativePath === "dist/worker/worker.mjs"
        ? sourceContract(entry.relativePath, invalidBytes, entry.patches)
        : entry);
      expect(() => isolateBeta3LifecycleRuntime({
        workspace,
        hostRoot,
        lifecycleRuntime,
        provenance: invalidProvenance
      })).toThrow(/not valid UTF-8/);
      await expect(readFile(coordinator)).resolves.toEqual(coordinatorSource);
    });
  });

  it("rejects a patch target that resolves through a symlink outside the installed host", async () => {
    await withHostFixture(async ({ fixtureRoot, workspace, hostRoot, lifecycleRuntime, worker, provenance }) => {
      const outside = join(fixtureRoot, "outside-worker.mjs");
      await writeFile(outside, workerSource);
      await rm(worker);
      await symlink(outside, worker);

      expect(() => isolateBeta3LifecycleRuntime({ workspace, hostRoot, lifecycleRuntime, provenance }))
        .toThrow(/symbolic link|real path/);
      await expect(readFile(outside)).resolves.toEqual(workerSource);
    });
  });

  it("rejects an initial patch target hard-linked outside the installed host", async () => {
    await withHostFixture(async ({ fixtureRoot, workspace, hostRoot, lifecycleRuntime, coordinator, worker, provenance }) => {
      const outside = join(fixtureRoot, "outside-worker-hard-link.mjs");
      await writeFile(outside, workerSource);
      await rm(worker);
      await link(outside, worker);

      expect(() => isolateBeta3LifecycleRuntime({ workspace, hostRoot, lifecycleRuntime, provenance }))
        .toThrow(/exactly one hard link/);
      await expect(readFile(outside)).resolves.toEqual(workerSource);
      await expect(readFile(coordinator)).resolves.toEqual(coordinatorSource);
    });
  });

  it("refuses to restore through a substituted symlink and never alters its outside target", async () => {
    await withHostFixture(async ({ fixtureRoot, workspace, hostRoot, lifecycleRuntime, worker, provenance }) => {
      const isolation = isolateBeta3LifecycleRuntime({ workspace, hostRoot, lifecycleRuntime, provenance });
      const outside = join(fixtureRoot, "outside-restore-target.mjs");
      const outsideBytes = Buffer.from("outside must remain unchanged");
      await writeFile(outside, outsideBytes);
      await rm(worker);
      await symlink(outside, worker);

      expect(() => isolation.restore()).toThrow(/restore every|symbolic link|identity changed/);
      await expect(readFile(outside)).resolves.toEqual(outsideBytes);
    });
  });

  it("refuses to restore through a substituted hard link and never alters its outside target", async () => {
    await withHostFixture(async ({ fixtureRoot, workspace, hostRoot, lifecycleRuntime, worker, provenance }) => {
      const isolation = isolateBeta3LifecycleRuntime({ workspace, hostRoot, lifecycleRuntime, provenance });
      const outside = join(fixtureRoot, "outside-restore-hard-link.mjs");
      const outsideBytes = Buffer.from("outside hard link must remain unchanged");
      await writeFile(outside, outsideBytes);
      await rm(worker);
      await link(outside, worker);

      expect(() => isolation.restore()).toThrow(/restore every|exactly one hard link|identity changed/);
      await expect(readFile(outside)).resolves.toEqual(outsideBytes);
    });
  });

  it("validates the exact Gateway proof from a contained SQLite file and cleans its portable validation copy", async () => {
    await withArtifactFixture(async ({ workspace, lifecycleRuntime, databasePath }) => {
      createValidLifecycleDatabase(databasePath);
      expect(() => assertGatewayLifecycleArtifacts({ workspace, lifecycleRuntime })).not.toThrow();
      await expect(readdir(workspace)).resolves.toEqual(["lifecycle-runtime"]);
    });
  });

  it.each([
    ["empty", async ({ databasePath }) => writeFile(databasePath, "")],
    ["malformed", async ({ databasePath }) => writeFile(databasePath, "not sqlite")],
    ["wrong schema", async ({ databasePath }) => {
      const database = new DatabaseSync(databasePath);
      database.exec("CREATE TABLE unrelated (value TEXT)");
      database.close();
    }]
  ])("rejects a %s lifecycle database", async (_label, prepare) => {
    await withArtifactFixture(async (fixture) => {
      await prepare(fixture);
      expect(() => assertGatewayLifecycleArtifacts(fixture)).toThrow();
      await expect(readdir(fixture.workspace)).resolves.toEqual(["lifecycle-runtime"]);
    });
  });

  it("rejects a lifecycle artifact symlink that escapes the disposable runtime", async () => {
    await withArtifactFixture(async ({ fixtureRoot, workspace, lifecycleRuntime, databasePath }) => {
      const outside = join(fixtureRoot, "outside.sqlite");
      createValidLifecycleDatabase(outside);
      await symlink(outside, databasePath);
      expect(() => assertGatewayLifecycleArtifacts({ workspace, lifecycleRuntime })).toThrow(/symbolic links/);
    });
  });
});
