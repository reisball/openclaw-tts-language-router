import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  assertGatewayIsolationAudit,
  assertGatewayLifecycleArtifacts,
  isolateBeta3LifecycleRuntime
} from "../scripts/lib/beta3-host-contract.mjs";

const lifecycleSource =
  'function resolveStateLifecycleRuntimeDirectory() {\n\treturn process.platform === "win32" ? path.join(os.homedir(), "AppData", "Local", "OpenClaw", "locks") : "/tmp";\n}\n';

async function withHostFixture(test) {
  const fixtureRoot = await mkdtemp(join(tmpdir(), "beta3-gateway-isolation-test-"));
  const workspace = join(fixtureRoot, "isolated");
  const hostRoot = join(workspace, "host");
  const lifecycleRuntime = join(workspace, "lifecycle-runtime");
  const coordinator = join(hostRoot, "dist", "state-database-coordinator-test.js");
  const worker = join(hostRoot, "dist", "worker", "worker.mjs");
  await mkdir(join(hostRoot, "dist", "worker"), { recursive: true });
  await mkdir(lifecycleRuntime, { recursive: true });
  await writeFile(coordinator, lifecycleSource);
  await writeFile(worker, lifecycleSource);
  try {
    await test({ fixtureRoot, workspace, hostRoot, lifecycleRuntime, coordinator, worker });
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
}

describe("exact beta.3 Gateway lifecycle isolation", () => {
  it("patches both installed-host runtimes inside the workspace and restores their exact bytes", async () => {
    await withHostFixture(async ({ workspace, hostRoot, lifecycleRuntime, coordinator, worker }) => {
      const isolation = isolateBeta3LifecycleRuntime({ workspace, hostRoot, lifecycleRuntime });

      expect(await readFile(coordinator, "utf8")).toContain(`return ${JSON.stringify(lifecycleRuntime)};`);
      expect(await readFile(worker, "utf8")).toContain(`return ${JSON.stringify(lifecycleRuntime)};`);
      expect(() => assertGatewayIsolationAudit(isolation.records, {
        workspace,
        hostRoot,
        lifecycleRuntime
      })).not.toThrow();

      isolation.restore();
      await expect(readFile(coordinator, "utf8")).resolves.toBe(lifecycleSource);
      await expect(readFile(worker, "utf8")).resolves.toBe(lifecycleSource);
    });
  });

  it("fails closed before mutation when the runtime target or exact host source escapes", async () => {
    await withHostFixture(async ({ fixtureRoot, workspace, hostRoot, lifecycleRuntime, coordinator, worker }) => {
      expect(() => isolateBeta3LifecycleRuntime({
        workspace,
        hostRoot,
        lifecycleRuntime: join(fixtureRoot, "outside")
      })).toThrow(/inside the isolated smoke directory/);
      await expect(readFile(coordinator, "utf8")).resolves.toBe(lifecycleSource);

      await writeFile(worker, "source drift");
      expect(() => isolateBeta3LifecycleRuntime({ workspace, hostRoot, lifecycleRuntime }))
        .toThrow(/lifecycle runtime source drifted/);
      await expect(readFile(coordinator, "utf8")).resolves.toBe(lifecycleSource);
    });
  });

  it("detects lifecycle artifacts outside the required isolated coordinator shape", () => {
    expect(() => assertGatewayLifecycleArtifacts([
      "openclaw-state-locks-1000/gateway-lifecycle.test.lock.sqlite"
    ])).not.toThrow();
    expect(() => assertGatewayLifecycleArtifacts([
      "outside/gateway-lifecycle.test.lock.sqlite"
    ])).toThrow(/inside the disposable runtime/);
  });
});
