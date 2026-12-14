import { T, useGT } from "gt-react";
import { X, Plus } from "lucide-react";
import { Button } from "@t3tools/client-ui/button";
import type { ComposerDraft } from "./drafts";

export function AttachmentPicker({
  expanded = false,
  disabled,
  attach,
}: {
  expanded?: boolean;
  disabled: boolean;
  attach: (files: File[]) => void;
}) {
  const gt = useGT();
  return (
    <label
      className={
        expanded
          ? "relative col-start-1 row-start-2 flex size-11 cursor-pointer items-center justify-center overflow-hidden rounded-full text-foreground-muted hover:bg-row-hover focus-within:ring-2 focus-within:ring-focus has-disabled:opacity-45"
          : "relative col-start-1 row-start-1 flex size-11 cursor-pointer items-center justify-center overflow-hidden rounded-full text-foreground-muted hover:bg-row-hover focus-within:ring-2 focus-within:ring-focus has-disabled:opacity-45"
      }
    >
      <Plus aria-hidden className="size-5" />
      <span className="sr-only">
        <T>Add attachment</T>
      </span>
      <input
        className="absolute inset-0 size-full cursor-pointer opacity-0"
        aria-label={gt`Add attachment`}
        type="file"
        multiple
        disabled={disabled}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          attach(files);
        }}
      />
    </label>
  );
}
export function AttachmentStrip({
  attachments,
  disabled,
  remove,
}: {
  attachments: ComposerDraft["attachments"];
  disabled: boolean;
  remove: (id: string) => void;
}) {
  const gt = useGT();
  if (!attachments.length) return null;
  return (
    <div className="max-h-36 overflow-y-auto flex flex-wrap gap-2 px-3 pt-2 pb-2">
      {attachments.map((image) => (
        <div className="relative" key={image.id}>
          {image.attachment.type === "file" ? (
            <span className="block max-w-48 wrap-anywhere rounded-xl bg-grouped-card p-3 text-footnote">
              {image.attachment.name}
            </span>
          ) : (
            <img
              src={image.attachment.dataUrl}
              alt={image.attachment.name}
              className="size-16 rounded-xl object-cover"
            />
          )}
          <div className="absolute -top-1 -right-1">
            <Button
              variant="secondary"
              size="icon-xs-pill"
              aria-label={gt`Remove attachment`}
              disabled={disabled}
              onClick={() => remove(image.id)}
            >
              <X />
            </Button>
          </div>
        </div>
      ))}
    </div>
  );
}
