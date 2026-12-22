import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { explainModelSelection } from "@t3tools/client-runtime/explain-question";
import { createModelSelection } from "@t3tools/shared/model";
import { T, useGT } from "gt-react";

import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { getProviderModelCapabilities } from "../../providerModels";
import { useEnvironmentProvidersIgnoringCheckedAt } from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { toastManager } from "../ui/toast";
import { ScopedSwitch } from "./ScopedSwitch";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingResetButton,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedModelDisabledReason } from "./useScopedModelAvailability";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

export function ExplainQuestionSettings() {
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  return (
    <SettingsSection id="explain-question" title={gt`Explain a question`}>
      <SettingsRow
        serverScoped
        {...searchableSetting("question-explain")}
        settingKeys={["questionExplainEnabled"]}
        description={gt`Adds Explain to question cards. It asks in your side chat.`}
        control={
          <ScopedSwitch
            settingKeys={["questionExplainEnabled"]}
            checked={settings.questionExplainEnabled}
            onCheckedChange={(checked) =>
              updateSettings({ questionExplainEnabled: Boolean(checked) })
            }
            aria-label={gt`Explain button`}
          />
        }
      />
      <ExplainModelRow />
    </SettingsSection>
  );
}

function ExplainModelRow() {
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["questionExplainModelSelection"]);
  const { target } = useSettingsScope();
  const providersByEnvironment = useEnvironmentProvidersIgnoringCheckedAt();
  const gt = useGT();
  const providers =
    (target ? providersByEnvironment.get(target.environmentId) : undefined) ??
    EMPTY_SERVER_PROVIDERS;
  const entries = providerInstanceEntriesFor(providers, settings, null);
  const modelDisabledReason = useScopedModelDisabledReason(
    "questionExplainModelSelection",
    settings,
    entries,
  );
  const chosen = settings.questionExplainModelSelection;
  const firstEntry = entries.find((entry) => entry.enabled && entry.isAvailable);
  const shown =
    chosen ??
    settings.defaultModelSelection ??
    (firstEntry?.models[0]
      ? createModelSelection(firstEntry.instanceId, firstEntry.models[0].slug)
      : null);
  const chosenEntry = entries.find((entry) => entry.instanceId === chosen?.instanceId);

  const save = (selection: ModelSelection) => {
    const reason = modelDisabledReason(selection.instanceId, selection.model);
    if (reason) {
      toastManager.add({
        type: "error",
        title: gt`Explain model not saved`,
        description: reason,
      });
      return;
    }
    updateSettings({ questionExplainModelSelection: selection });
  };
  const pick = (instanceId: ProviderInstanceId, model: string) => {
    if (!mixed && chosen?.instanceId === instanceId && chosen.model === model) return;
    const entry = entries.find((candidate) => candidate.instanceId === instanceId);
    save(
      explainModelSelection(
        createModelSelection(instanceId, model),
        entry && getProviderModelCapabilities(entry.models, model, entry.driverKind),
      ),
    );
  };

  return (
    <SettingsRow
      serverScoped
      settingKeys={["questionExplainModelSelection"]}
      mixed={mixed}
      {...searchableSetting("question-explain-model")}
      title={gt`Model`}
      description={gt`Account, model, effort and fast mode.`}
      status={
        chosen === null && !mixed
          ? gt`Uses the conversation's own account and model, at medium effort with fast mode off.`
          : null
      }
      resetAction={
        mixed || chosen !== null ? (
          <SettingResetButton
            ariaLabel={gt`Reset explain model to default`}
            onClick={() => updateSettings({ questionExplainModelSelection: null })}
          />
        ) : null
      }
      control={
        shown ? (
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
            <ProviderModelPicker
              environmentId={target?.environmentId ?? null}
              activeInstanceId={shown.instanceId}
              model={shown.model}
              lockedProvider={null}
              instanceEntries={entries}
              modelOptionsByInstance={getCustomModelOptionsByInstance(
                settings,
                providers,
                shown.instanceId,
                shown.model,
              )}
              triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
              triggerAriaLabel={gt`Explain model`}
              {...(mixed
                ? { triggerLabel: gt({ context: "values differ across targets" })`Mixed` }
                : chosen === null
                  ? { triggerLabel: gt`Same as conversation` }
                  : {})}
              getModelDisabledReason={modelDisabledReason}
              onInstanceModelChange={pick}
            />
            {chosen !== null && chosenEntry && !mixed ? (
              <TraitsPicker
                provider={chosenEntry.driverKind}
                models={chosenEntry.models}
                model={chosen.model}
                modelOptions={chosen.options ?? []}
                allowPromptInjectedEffort={false}
                triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                onModelOptionsChange={(options) =>
                  save(createModelSelection(chosen.instanceId, chosen.model, options))
                }
              />
            ) : null}
          </div>
        ) : (
          <span className="text-sm text-muted-foreground">
            <T>No providers available</T>
          </span>
        )
      }
    />
  );
}
