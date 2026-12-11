import { useState } from "react";
import { useGT, T } from "gt-react";
import { Check, Copy } from "lucide-react";
import { Button } from "@t3tools/client-ui/button";

export function CopyButton({ text }: { text: string }) {
  const gt = useGT();
  const [copied, setCopied] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  return (
    <>
      <Button
        variant="ghost-muted"
        size="icon-sm-pill"
        aria-label={copied === text ? gt`Copied` : gt`Copy message`}
        onClick={() => {
          setFailed(false);
          void (navigator.clipboard?.writeText(text) ?? Promise.reject()).then(
            () => setCopied(text),
            () => setFailed(true),
          );
        }}
      >
        {copied === text ? <Check /> : <Copy />}
      </Button>
      {failed && (
        <span role="alert" className="text-caption text-danger-foreground">
          <T>Could not copy. Select the text to copy it manually.</T>
        </span>
      )}
    </>
  );
}
