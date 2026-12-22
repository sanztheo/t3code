import {
  parseSolvaUsageLink,
  SolvaUsageError,
  type SolvaUsageReadInput,
  SolvaUsageReport,
} from "@t3tools/contracts/solvaUsage";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as ServerSettings from "../serverSettings.ts";

/** Reads what is left with each provider Solva pays, from the route the user's link names. */
export class SolvaUsage extends Context.Service<
  SolvaUsage,
  {
    readonly read: (input: SolvaUsageReadInput) => Effect.Effect<SolvaUsageReport, SolvaUsageError>;
  }
>()("t3/solvaUsage/SolvaUsage") {}

const decodeAnswer = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ success: Schema.Literal(true), data: SolvaUsageReport })),
);

const make = Effect.gen(function* () {
  const http = yield* HttpClient.HttpClient;
  const settingsService = yield* ServerSettings.ServerSettingsService;

  const read = Effect.fn("SolvaUsage.read")(function* (input: SolvaUsageReadInput) {
    const { solvaUsageLink } = yield* settingsService.getSettings.pipe(
      // oxlint-disable-next-line t3code/require-error-cause -- wire error with no cause field: settings hold the token
      Effect.mapError(() => new SolvaUsageError({ reason: "linkMissing" })),
    );
    if (solvaUsageLink === "") return yield* new SolvaUsageError({ reason: "linkMissing" });
    const link = parseSolvaUsageLink(solvaUsageLink);
    if (link === null) return yield* new SolvaUsageError({ reason: "linkInvalid" });

    const url = new URL(link.url);
    if (input.fresh === true) url.searchParams.set("fresh", "1");
    const answer = yield* http
      .execute(
        HttpClientRequest.get(url).pipe(
          HttpClientRequest.setHeader("Accept", "application/json"),
          HttpClientRequest.bearerToken(link.token),
        ),
      )
      .pipe(
        Effect.flatMap((response) =>
          response.text.pipe(Effect.map((text) => ({ status: response.status, text }))),
        ),
        // The route never redirects, and following one could hand the token to another host.
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        Effect.timeout("30 seconds"),
        // oxlint-disable-next-line t3code/require-error-cause -- the transport error holds the request, whose header carries the token
        Effect.mapError(() => new SolvaUsageError({ reason: "unreachable" })),
      );
    if (answer.status === 401) return yield* new SolvaUsageError({ reason: "tokenRefused" });
    if (answer.status !== 200) {
      return yield* new SolvaUsageError({ reason: "unreachable", status: answer.status });
    }
    const { data } = yield* decodeAnswer(answer.text).pipe(
      // oxlint-disable-next-line t3code/require-error-cause -- the decode error quotes balances, and clients show only the reason
      Effect.mapError(() => new SolvaUsageError({ reason: "unreadable" })),
    );
    return data;
  });

  return SolvaUsage.of({ read });
});

export const layer = Layer.effect(SolvaUsage, make);
