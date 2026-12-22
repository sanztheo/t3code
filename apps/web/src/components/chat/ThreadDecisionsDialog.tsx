import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react";
import { PencilIcon } from "lucide-react";
import { useState } from "react";

import { useAssetUrls } from "~/assets/assetUrls";
import { useTheme } from "~/hooks/useTheme";
import { formatBytes } from "~/lib/formatBytes";
import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { textDirection } from "~/textDirection";
import { isFileAttachment, isImageAttachment } from "~/types";
import ChatMarkdown from "../ChatMarkdown";
import { AttachmentImage } from "../media/AttachmentImage";
import { RelativeTime } from "../RelativeTime";
import { CheckboxMark } from "../ui/checkbox";
import { Dialog, DialogHeader, DialogPopup, DialogTitle } from "../ui/dialog";
import { OptionRadio } from "./ComposerPendingUserInputPanel";
import { ExpandedImageDialog } from "./ExpandedImageDialog";
import { buildExpandedImagePreview, type ExpandedImagePreview } from "./ExpandedImagePreview";
import { PierreEntryIcon } from "./PierreEntryIcon";
import { type ThreadDecisionRow, ThreadDecisionSummary } from "./ThreadDecisionSummary";

export function ThreadDecisionsDialog({
  rows,
  selectedKey,
  onSelect,
  threadRef,
  cwd,
}: {
  readonly rows: ReadonlyArray<ThreadDecisionRow>;
  readonly selectedKey: string | null;
  readonly onSelect: (key: string | null) => void;
  readonly threadRef: ScopedThreadRef;
  readonly cwd: string | undefined;
}) {
  const gt = useGT();
  const selected = rows.find((row) => row.key === selectedKey);
  return (
    <Dialog open={selected !== undefined} onOpenChange={(open) => !open && onSelect(null)}>
      {/* Opaque whatever the glass setting: the chat showing through hurts reading long text. */}
      <DialogPopup className="h-[min(46rem,85dvh)] max-w-5xl overflow-hidden [--glass-backdrop-filter:none] [--glass-opacity:100%]">
        <DialogHeader>
          <DialogTitle>
            <T>Decisions</T>
          </DialogTitle>
        </DialogHeader>
        <div className="grid min-h-0 flex-1 border-t max-sm:grid-rows-[minmax(0,11rem)_minmax(0,1fr)] sm:grid-cols-[minmax(0,19rem)_minmax(0,1fr)]">
          <ul
            aria-label={gt`Decisions`}
            className="m-0 min-h-0 list-none overflow-y-auto p-2 max-sm:border-b sm:border-e"
          >
            {rows.map((row) => (
              <li key={row.key}>
                <button
                  type="button"
                  aria-current={row.key === selectedKey}
                  onClick={() => onSelect(row.key)}
                  className={cn(
                    "flex w-full cursor-pointer rounded-lg px-2.5 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    row.key === selectedKey ? "bg-accent" : "hover:bg-accent/50",
                  )}
                >
                  <ThreadDecisionSummary row={row} />
                </button>
              </li>
            ))}
          </ul>
          {selected ? (
            <DecisionDetail
              key={selected.key}
              row={selected}
              threadRef={threadRef}
              cwd={cwd}
              onClose={() => onSelect(null)}
            />
          ) : null}
        </div>
      </DialogPopup>
    </Dialog>
  );
}

function DecisionDetail({
  row,
  threadRef,
  cwd,
  onClose,
}: {
  readonly row: ThreadDecisionRow;
  readonly threadRef: ScopedThreadRef;
  readonly cwd: string | undefined;
  readonly onClose: () => void;
}) {
  const { question } = row;
  return (
    <article className="min-h-0 overflow-y-auto p-6 wrap-anywhere">
      <header className="mb-3 flex items-baseline gap-4">
        <h3 className="min-w-0 flex-1 font-semibold" dir={textDirection(question.header)}>
          {question.header}
        </h3>
        <span className="shrink-0 text-xs text-muted-foreground">
          {row.answered ? (
            <RelativeTime timestamp={row.closedAt} />
          ) : (
            <T context="a question the user left without an answer">Not answered</T>
          )}
        </span>
      </header>
      <ChatMarkdown text={question.question} cwd={cwd} threadRef={threadRef} lineBreaks />
      <div className="mt-5 flex flex-col gap-2">
        {row.wrote !== null || row.attachments.length > 0 ? (
          <section className="rounded-lg border border-primary/50 bg-primary/8 px-3.5 py-3">
            <h4 className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              {row.wrote !== null ? (
                <>
                  <PencilIcon aria-hidden className="size-3.5" />
                  <T>You wrote</T>
                </>
              ) : (
                <T>Attached files</T>
              )}
            </h4>
            {row.wrote !== null ? (
              <p className="text-sm whitespace-pre-wrap" dir={textDirection(row.wrote)}>
                {row.wrote}
              </p>
            ) : null}
            {row.attachments.length > 0 ? (
              <DecisionAttachments
                attachments={row.attachments}
                threadRef={threadRef}
                onClose={onClose}
              />
            ) : null}
          </section>
        ) : null}
        {question.options.map((option) => {
          const chosen = row.chosen.includes(option);
          return (
            <div
              key={option.value ?? option.label}
              data-chosen={chosen ? "" : undefined}
              className={cn(
                "flex items-start gap-2.5 rounded-lg border px-3.5 py-2.5",
                chosen ? "border-primary/50 text-foreground" : "text-foreground/70",
              )}
            >
              <span className="flex h-5 shrink-0 items-center">
                {question.multiSelect ? (
                  <CheckboxMark checked={chosen} variant="contrast" />
                ) : (
                  <OptionRadio checked={chosen} />
                )}
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-sm font-medium" dir={textDirection(option.label)}>
                  {option.label}
                  {chosen ? (
                    <span className="sr-only">
                      {" "}
                      <T context="the option the user picked">Chosen</T>
                    </span>
                  ) : null}
                </span>
                {option.description !== option.label ? (
                  <span
                    className="text-xs whitespace-pre-line text-secondary-label"
                    dir={textDirection(option.description)}
                  >
                    {option.description}
                  </span>
                ) : null}
                {option.preview ? (
                  <ChatMarkdown
                    text={option.preview}
                    cwd={cwd}
                    threadRef={threadRef}
                    lineBreaks
                    className="text-xs"
                  />
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </article>
  );
}

/** Images shown in place and enlarged on click; a file opens in the panel, behind this window. */
function DecisionAttachments({
  attachments,
  threadRef,
  onClose,
}: {
  readonly attachments: ThreadDecisionRow["attachments"];
  readonly threadRef: ScopedThreadRef;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { resolvedTheme } = useTheme();
  const [enlarged, setEnlarged] = useState<ExpandedImagePreview | null>(null);
  const images = attachments.filter(isImageAttachment);
  const urls = useAssetUrls(
    threadRef.environmentId,
    images.map(({ id }) => ({ _tag: "attachment" as const, attachmentId: id })),
  );
  const shown = images.map((image, index) => {
    const previewUrl = urls[index];
    return previewUrl ? { ...image, previewUrl } : image;
  });
  return (
    <div className="mt-2 flex flex-wrap items-start gap-2">
      {shown.map((image) => (
        <button
          key={image.id}
          type="button"
          aria-label={gt`Preview ${{ label: image.name }}`}
          disabled={image.previewUrl === undefined}
          onClick={() => setEnlarged(buildExpandedImagePreview(shown, image.id))}
          className="min-h-12 max-w-full min-w-24 cursor-zoom-in overflow-hidden rounded-md border bg-background focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        >
          {image.previewUrl === undefined ? null : (
            <AttachmentImage
              name={image.name}
              mimeType={image.mimeType}
              src={image.previewUrl}
              alt={image.name}
              className="mx-auto block max-h-40 max-w-full"
            />
          )}
        </button>
      ))}
      {attachments.filter(isFileAttachment).map((file) => (
        <button
          key={file.id}
          type="button"
          aria-label={gt`Preview ${{ label: file.name }}`}
          onClick={() => {
            onClose();
            useRightPanelStore.getState().openAttachment(threadRef, file);
          }}
          className="flex max-w-full cursor-pointer items-center gap-2 rounded-md border bg-background px-2.5 py-2 text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <PierreEntryIcon pathValue={file.name} kind="file" theme={resolvedTheme} />
          <span className="min-w-0 truncate" dir={textDirection(file.name)}>
            {file.name}
          </span>
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {formatBytes(file.sizeBytes)}
          </span>
        </button>
      ))}
      {enlarged ? (
        <ExpandedImageDialog preview={enlarged} onClose={() => setEnlarged(null)} />
      ) : null}
    </div>
  );
}
