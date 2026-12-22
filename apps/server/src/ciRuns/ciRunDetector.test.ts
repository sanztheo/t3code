import { describe, expect, it } from "@effect/vitest";

import { ciRunIntents, type CiRunIntent } from "./ciRunDetector.ts";

const web = { host: "github.com", repository: "acme/web" };
const api = { host: "github.com", repository: "acme/api" };
const url = (repository: string, id: number) =>
  `https://github.com/${repository}/actions/runs/${id}`;
const run = (runId: number, repository: CiRunIntent["repository"], cwd = "") =>
  ({ kind: "run", runId, repository, cwd }) satisfies CiRunIntent;

const intents = (input: string, output = "", state: "running" | "ok" | "failed" = "ok") =>
  ciRunIntents({ input, output, ended: state !== "running", succeeded: state === "ok" });

describe("ciRunIntents", () => {
  it.each<{ input: string; output?: string; expected: ReadonlyArray<CiRunIntent> }>([
    { input: "gh run watch 5001 -R acme/api --exit-status", expected: [run(5001, api)] },
    { input: "cd services/api && gh run watch 5001", expected: [run(5001, null, "services/api")] },
    {
      input: "until gh run view 5001 -R acme/api --json status | grep completed; do sleep 5; done",
      expected: [run(5001, api)],
    },
    {
      input: "gh workflow run ci.yml -R acme/web --ref feature",
      output: `✓ Created workflow_dispatch event for ci.yml at feature\n${url("acme/web", 5002)}\n`,
      expected: [run(5002, web)],
    },
    {
      input: "./ship.sh",
      output: `pushed\nCI: ${url("acme/web", 5003)}/job/9\n`,
      expected: [run(5003, web)],
    },
    {
      input: "gh run rerun 5001 --failed -R acme/api",
      expected: [{ kind: "rerun", runId: 5001, repository: api, cwd: "" }],
    },
    {
      input: "git -C packages/web push origin HEAD:refs/heads/feature",
      output: "To github.com:acme/web.git\n   1111111..2222222  HEAD -> feature\n",
      expected: [{ kind: "commit", rev: "2222222", repository: web, cwd: "packages/web" }],
    },
  ])("follows what $input waits for or starts", ({ input, output, expected }) => {
    expect(intents(input, output)).toEqual(expected);
  });

  it("follows a wait while it still runs, and what it prints only once it ended", () => {
    expect(intents("gh run watch 5001 -R acme/api", "", "running")).toEqual([run(5001, api)]);
    expect(intents("./ship.sh", url("acme/web", 5003), "running")).toEqual([]);
  });

  it.each([
    ["gh run list -R acme/web", [1, 2].map((id) => url("acme/web", 6000 + id)).join("\n")],
    ["gh run view 5001 -R acme/api", "completed success"],
    ["cat notes.md", `The run was ${url("acme/web", 5004)}`],
    ["echo 'gh run watch 5001'", "gh run watch 5001"],
    ["./report.sh", [1, 2, 3, 4].map((id) => url("acme/web", 6000 + id)).join("\n")],
    ["gh run watch $RUN_ID -R acme/web", ""],
    ["git push origin feature", "Everything up-to-date\n"],
  ])("leaves %s alone", (input, output) => {
    expect(intents(input, output)).toEqual([]);
  });

  it("leaves a rejected push alone", () => {
    expect(
      intents(
        "git push origin feature",
        "To github.com:acme/web.git\n ! [rejected]  feature -> feature (fetch first)\n",
        "failed",
      ),
    ).toEqual([]);
  });
});
