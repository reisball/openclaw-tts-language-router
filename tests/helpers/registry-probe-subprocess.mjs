import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

export async function runWithRegistryProbe({
  smokeScript,
  cwd = process.cwd(),
  stdout = "",
  stderr = "",
  status = 1,
  signal,
  provideNpm = true,
  omitPath = false
}) {
  const fixtureRoot = await mkdtemp(join(tmpdir(), "registry-probe-test-"));
  const executableDirectory = join(fixtureRoot, "bin");
  const hostTemp = join(fixtureRoot, "host-temp");
  await mkdir(executableDirectory);
  await mkdir(hostTemp);

  try {
    if (provideNpm) {
      const fakeNpm = join(executableDirectory, "npm");
      await writeFile(fakeNpm, [
        `#!${process.execPath}`,
        `process.stdout.write(${JSON.stringify(stdout)});`,
        `process.stderr.write(${JSON.stringify(stderr)});`,
        signal ? `process.kill(process.pid, ${JSON.stringify(signal)});` : `process.exitCode = ${status};`,
        ""
      ].join("\n"));
      await chmod(fakeNpm, 0o755);
    }

    const childEnvironment = {
      ...process.env,
      PATH: executableDirectory,
      TMPDIR: hostTemp,
      TMP: hostTemp,
      TEMP: hostTemp
    };
    if (omitPath) {
      delete childEnvironment.PATH;
      delete childEnvironment.Path;
    }
    const result = spawnSync(process.execPath, [smokeScript], {
      cwd,
      env: childEnvironment,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 10_000
    });
    const remainingHostTrees = await readdir(hostTemp);
    return { result, remainingHostTrees };
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
}
