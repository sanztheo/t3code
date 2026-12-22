import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { parseSolvaUsageLink } from "@t3tools/contracts/solvaUsage";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { usePrimaryEnvironment } from "../../state/environments";
import { Button } from "../ui/button";
import { SecretInput } from "./SecretInput";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

/** The link lives on the local server, whose settings the Solva usage window reads. */
export function SolvaUsageSettings({
  environmentId,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly readOnly: boolean;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const primary = usePrimaryEnvironment();
  const [rejected, setRejected] = useState(false);
  if (primary?.environmentId !== environmentId) return null;
  const configured = Boolean(primary.serverConfig?.settings.solvaUsageLink);

  return (
    <SettingsSection {...searchableSetting("solva-usage")}>
      <SettingsRow
        title={gt`Link`}
        description={gt`Shows what is left with each provider Solva pays, from the command palette.`}
        status={
          rejected ? (
            <span role="alert" className="text-destructive-foreground">
              <T>Not saved. The link must start with https:// and end with # and its token.</T>
            </span>
          ) : null
        }
        control={
          readOnly ? null : (
            <div className="flex w-full items-center gap-2 @min-[32rem]/settings-row:w-72">
              <SecretInput
                size="sm"
                className="min-w-0 flex-1"
                aria-label={gt`Solva usage link`}
                placeholder={gt`Paste the link`}
                configured={configured}
                value=""
                onCommit={(next) => {
                  const link = next.trim();
                  if (link === "") return;
                  const valid = parseSolvaUsageLink(link) !== null;
                  setRejected(!valid);
                  if (valid) updateSettings({ solvaUsageLink: link });
                }}
              />
              {configured ? (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => updateSettings({ solvaUsageLink: "" })}
                >
                  <T>Remove</T>
                </Button>
              ) : null}
            </div>
          )
        }
      />
    </SettingsSection>
  );
}
