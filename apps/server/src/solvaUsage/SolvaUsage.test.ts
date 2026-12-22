import { assert, expect, it } from "@effect/vitest";
import { type SolvaUsageReadInput, SolvaUsageReport } from "@t3tools/contracts/solvaUsage";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerSettings from "../serverSettings.ts";
import * as SolvaUsage from "./SolvaUsage.ts";

const TOKEN = "example-token";
const LINK = `https://usage.example/report#${TOKEN}`;
const DAILY = Array.from({ length: 30 }, () => 1);
const REPORT: SolvaUsageReport = {
  version: 1,
  readAt: "2026-12-22T21:00:00.000Z",
  days: DAILY.map((_, index) => `2026-11-${String(index + 1).padStart(2, "0")}`),
  providers: [
    {
      id: "newcomer",
      name: "Newcomer",
      readAt: null,
      failed: true,
      balance: null,
      cost: null,
      usage: null,
    },
  ],
};

interface Sent {
  readonly url: string;
  readonly authorization: string | undefined;
}

const read = (link: string, respond: () => Response, input: SolvaUsageReadInput = {}) => {
  const sent: Sent[] = [];
  const client = HttpClient.make((request, url) =>
    Effect.sync(() => {
      sent.push({ url: url.href, authorization: request.headers.authorization });
      return HttpClientResponse.fromWeb(request, respond());
    }),
  );
  return Effect.gen(function* () {
    const service = yield* SolvaUsage.SolvaUsage;
    const result = yield* Effect.result(service.read(input));
    return { result, sent };
  }).pipe(
    Effect.provide(
      SolvaUsage.layer.pipe(
        Layer.provide(ServerSettings.layerTest({ solvaUsageLink: link })),
        Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
      ),
    ),
  );
};

it.effect("sends the link's token in the header only, and keeps a provider it does not know", () =>
  Effect.gen(function* () {
    const { result, sent } = yield* read(
      LINK,
      () =>
        Response.json({
          success: true,
          data: { ...REPORT, added: "later", providers: [{ ...REPORT.providers[0], plan: "pro" }] },
        }),
      { fresh: true },
    );
    assert(result._tag === "Success");
    expect(result.success).toEqual(REPORT);
    expect(sent).toEqual([
      {
        url: "https://usage.example/report?fresh=1",
        authorization: `Bearer ${TOKEN}`,
      },
    ]);
  }),
);

const ok = () => Response.json({ success: true, data: REPORT });

it.effect.each([
  { name: "no link", link: "", respond: ok, reason: "linkMissing", requests: 0 },
  {
    name: "a link without a token",
    link: "https://usage.example/report",
    respond: ok,
    reason: "linkInvalid",
    requests: 0,
  },
  {
    name: "plain HTTP to another machine",
    link: `http://usage.example/report#${TOKEN}`,
    respond: ok,
    reason: "linkInvalid",
    requests: 0,
  },
  {
    name: "a refused token",
    link: LINK,
    respond: () => Response.json({ success: false, error: "UNAUTHORIZED" }, { status: 401 }),
    reason: "tokenRefused",
    requests: 1,
  },
  {
    name: "a server error that repeats the token",
    link: LINK,
    respond: () => new Response(TOKEN, { status: 503 }),
    reason: "unreachable",
    requests: 1,
  },
  {
    name: "an answer that is not the report",
    link: LINK,
    respond: () => Response.json({ success: true, data: { version: 1, days: [TOKEN] } }),
    reason: "unreadable",
    requests: 1,
  },
])("says why it could not read: $name", ({ link, respond, reason, requests }) =>
  Effect.gen(function* () {
    const { result, sent } = yield* read(link, respond);
    assert(result._tag === "Failure");
    expect(result.failure.reason).toBe(reason);
    expect(sent).toHaveLength(requests);
    expect(`${result.failure.message}${JSON.stringify(result.failure)}`).not.toContain(TOKEN);
  }),
);
