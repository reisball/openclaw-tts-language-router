import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { describe, expect, it } from "vitest";
import { parseDocument } from "yaml";

const root = process.cwd();
function load(path) {
  const document = parseDocument(readFileSync(join(root, path), "utf8"), { uniqueKeys: true });
  expect(document.errors).toEqual([]);
  return document.toJS();
}
const workflowPaths = readdirSync(join(root, ".github/workflows")).map((name) => `.github/workflows/${name}`);

describe("router-specific CI contracts", () => {
  it("parses every workflow and pins external Actions with read-only permissions", () => {
    for (const path of workflowPaths) {
      const workflow = load(path);
      expect(workflow.permissions).toEqual({ contents: "read" });
      for (const job of Object.values(workflow.jobs)) {
        expect(job.uses === undefined || job.uses.startsWith("./.github/workflows/")).toBe(true);
        for (const step of job.steps ?? []) {
          if (step.uses && !step.uses.startsWith("./")) expect(step.uses).toMatch(/@[a-f0-9]{40}$/u);
        }
      }
    }
    expect(load(".github/actions/install-opus/action.yml").runs.using).toBe("composite");
    expect(load(".github/dependabot.yml").updates.map((entry) => entry["package-ecosystem"])).toEqual(["github-actions", "npm"]);
  });

  it("requires all PR gates and preserves existing Node and host coverage", () => {
    const ci = load(".github/workflows/ci.yml");
    expect(ci.on).toHaveProperty("pull_request");
    expect(ci.jobs.required.if).toBe("always()");
    expect([...ci.jobs.required.needs].sort()).toEqual(Object.keys(ci.jobs).filter((key) => key !== "required").sort());
    expect(ci.jobs.required.steps[0].env.RESULTS).toBe("${{ toJSON(needs) }}");
    expect(ci.jobs.required.steps[0].run).toContain('j.result!=="success"');
    expect(ci.jobs.quality.strategy.matrix.node).toEqual([22, 24, 25]);
    expect(ci.jobs["legacy-install"].strategy.matrix.node).toEqual([22, 24, 25]);
    expect(ci.jobs.host.strategy.matrix.host).toEqual(["2026.11.13", "2026.12.1-beta.4", "2026.12.1", "2026.12.2", "2026.12.3", "2026.12.6-beta.1"]);
    for (const script of ["host:beta3:smoke", "peer:install:smoke"]) {
      expect(ci.jobs["legacy-install"].steps.some((step) => step.run === `npm run ${script} -- --require-completion`)).toBe(true);
    }
    expect(ci.jobs.quality.steps.some((step) => step.uses === "./.github/actions/install-opus")).toBe(true);
  });

  it("keeps dynamic SDK probes separate from deterministic PR gates", () => {
    const workflow = load(".github/workflows/compatibility.yml");
    expect(Object.keys(workflow.on).sort()).toEqual(["schedule", "workflow_dispatch"]);
    expect(workflow.jobs.current.strategy.matrix.host).toEqual(["latest", "extended-stable", "beta"]);
    expect(workflow.jobs.current.strategy.matrix.include).toContainEqual({ host: "latest", node: 26 });
    expect(workflow.jobs.current.with["probe-unadmitted"]).toBe("${{ matrix.host == 'beta' }}");
    const host = load(".github/workflows/host.yml");
    expect(host.on.workflow_call.inputs["probe-unadmitted"].default).toBe(false);
    expect(host.jobs.test.steps.find((step) => step.name === "Verify the packed plugin on the selected host").shell).toBe("bash");
  });

  it("runs real model inference only on the separate scheduled/manual workflow", () => {
    const workflow = load(".github/workflows/lid-model.yml");
    expect(Object.keys(workflow.on).sort()).toEqual(["schedule", "workflow_dispatch"]);
    expect(workflow.jobs.model.steps.some((step) => step.run === "npm run model:smoke")).toBe(true);
    const ci = load(".github/workflows/ci.yml");
    expect(JSON.stringify(ci)).not.toContain("model:smoke");
  });
});
