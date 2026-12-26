import { SolvaUsageError } from "@t3tools/contracts/solvaUsage";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";

import { Button } from "../ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";

const isSolvaUsageError = Schema.is(SolvaUsageError);

function useFailureCopy(failure: unknown) {
  const gt = useGT();
  if (!isSolvaUsageError(failure)) {
    return {
      title: gt`Solva usage could not be loaded`,
      description: gt`The local T3 Code server did not answer.`,
      fix: "retry" as const,
    };
  }
  switch (failure.reason) {
    case "linkMissing":
      return {
        title: gt`No Solva link is saved`,
        description: gt`Paste the link in Settings to see what is left with each provider.`,
        fix: "settings" as const,
      };
    case "linkInvalid":
      return {
        title: gt`The saved link is not valid`,
        description: gt`It must start with https:// and end with # and its token. Paste it again in Settings.`,
        fix: "settings" as const,
      };
    case "tokenRefused":
      return {
        title: gt`Solva refused the link`,
        description: gt`Its token was removed or replaced. Paste a new link in Settings.`,
        fix: "settings" as const,
      };
    case "unreachable":
      return {
        title: gt`Solva could not be reached`,
        description:
          failure.status === undefined
            ? gt`Check the connection, then try again.`
            : gt`It answered with HTTP ${{ status: failure.status }}. Try again in a moment.`,
        fix: "retry" as const,
      };
    case "unreadable":
      return {
        title: gt`Solva’s answer could not be read`,
        description: gt`Solva and this version of T3 Code may not match.`,
        fix: "retry" as const,
      };
  }
}

/** Why the providers were not read, in place of their figures. */
export function SolvaUsageFailure({
  failure,
  onRetry,
}: {
  readonly failure: unknown;
  readonly onRetry: () => void;
}) {
  const { title, description, fix } = useFailureCopy(failure);
  const navigate = useNavigate();
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        {fix === "settings" ? (
          <Button
            size="sm"
            onClick={() => void navigate({ to: "/settings/providers", hash: "solva-usage" })}
          >
            <T>Open Settings</T>
          </Button>
        ) : (
          <Button size="sm" onClick={onRetry}>
            <T>Try again</T>
          </Button>
        )}
      </EmptyContent>
    </Empty>
  );
}

/** The same in a sentence, over figures that are old or incomplete. */
export function SolvaUsageFailureText({ failure }: { readonly failure: unknown }) {
  const { title, description } = useFailureCopy(failure);
  return `${title}. ${description}`;
}
