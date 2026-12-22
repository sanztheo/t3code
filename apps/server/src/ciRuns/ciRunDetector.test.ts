import { describe, expect, it } from "@effect/vitest";

import {
  backgroundEnd,
  backgroundLaunch,
  ciRunIntents,
  type CiRunIntent,
} from "./ciRunDetector.ts";

const web = { host: "github.com", repository: "acme/web" };
const api = { host: "github.com", repository: "acme/api" };
const url = (repository: string, id: number) =>
  `https://github.com/${repository}/actions/runs/${id}`;
const run = (runId: number, repository: CiRunIntent["repository"], cwd = "") =>
  ({ kind: "run", runId, repository, cwd }) satisfies CiRunIntent;
const printed = (runId: number, listed = false) =>
  ({ kind: "printed", runId, listed, repository: web, cwd: "" }) satisfies CiRunIntent;
const urls = (count: number) =>
  Array.from({ length: count }, (_, index) => url("acme/web", 6001 + index)).join("\n");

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
      expected: [printed(5002)],
    },
    {
      input: "./ship.sh",
      output: `pushed\nCI: ${url("acme/web", 5003)}/job/9\n`,
      expected: [printed(5003)],
    },
    {
      input: "gh run watch 5003 --exit-status",
      output: `View run on GitHub: ${url("acme/web", 5003)}\n`,
      expected: [run(5003, web)],
    },
    { input: "gh run list -R acme/web", output: urls(1), expected: [printed(6001, true)] },
    {
      input: "./report.sh",
      output: urls(7),
      expected: [6007, 6006, 6005, 6004, 6003, 6002].map((id) => printed(id, true)),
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

  it("follows a command that still runs, up to a number that may be cut", () => {
    expect(intents("gh run watch 5001 -R acme/api", "", "running")).toEqual([run(5001, api)]);
    const output = `${url("acme/web", 5003)}\n${url("acme/web", 50)}`;
    expect(intents("./ship.sh", output, "running")).toEqual([printed(5003)]);
  });

  it("finds the output file of a command Claude runs in the background", () => {
    const file = "/private/tmp/claude-501/project/session/tasks/bnblw0vdm.output";
    expect(
      backgroundLaunch(
        `Command running in background with ID: bnblw0vdm. Output is being written to: ${file}. You will be notified when it completes.`,
      ),
    ).toEqual({ file, taskId: "bnblw0vdm" });
    expect(
      backgroundLaunch(
        `building\nCommand did not complete within its 120s timeout and was moved to the background (ID: bnblw0vdm). Output is being written to: ${file}. You will be notified when it completes.`,
      ),
    ).toEqual({ file, taskId: "bnblw0vdm" });
    expect(backgroundLaunch(`see Output is being written to: ${file}`)).toBeNull();
    expect(backgroundEnd("green\n\n[exited with code 1]\n")).toEqual({
      killed: false,
      succeeded: false,
      code: 1,
    });
    expect(backgroundEnd("still going\n")).toBeNull();
  });

  it.each([
    ["while sleep 9; do gh run list -R acme/web --json url; done", urls(1)],
    ["gh run view 5001 -R acme/api", "completed success"],
    ["echo 'gh run watch 5001'", "gh run watch 5001"],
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
