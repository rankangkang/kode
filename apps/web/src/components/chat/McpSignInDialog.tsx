import {
  MCP_SIGN_IN_TIMEOUT_MS,
  isLoopbackAuthorizationRequest,
} from "@t3tools/shared/oauthCallback";
import { T, useGT } from "gt-react";
import { CheckIcon, CopyIcon, ExternalLinkIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useStableCallback } from "../../hooks/useStableCallback";
import { ensureLocalApi } from "../../localApi";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";

/** A step's outcome: the page to approve on (null: already signed in), or why it failed. */
export type McpSignInStep<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly message: string };

type SignIn =
  | { readonly phase: "starting" }
  | {
      readonly phase: "ready" | "waiting" | "finishing";
      readonly url: string;
    }
  | { readonly phase: "failed"; readonly url: string | null; readonly message: string };

function cancelCallback(url: string | null) {
  const cancel = window.desktopBridge?.cancelMcpAuthCallback;
  if (url && cancel) void cancel(url).catch(() => undefined);
}

/** The client receives loopback callbacks where supported; the target environment keeps tokens. */
export function useMcpSignInDialog(
  options: {
    readonly server: string;
    readonly start: () => Promise<McpSignInStep<string | null>>;
    readonly complete: (callbackUrl: string) => Promise<McpSignInStep<unknown>>;
  } | null,
) {
  const [active, setActive] = useState<typeof options>(null);
  const server = active?.server ?? options?.server ?? "";
  const gt = useGT();
  const formId = useId();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const [signIn, setSignIn] = useState<SignIn | null>(null);
  const [callbackUrl, setCallbackUrl] = useState("");
  const [manual, setManual] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // Counts attempts, so a result that lands after a close or a restart changes nothing.
  const attempt = useRef(0);
  const authorization = useRef<string | null>(null);
  const receiving = useRef<string | null>(null);
  const listening = useRef<string | null>(null);
  const automaticUnavailable = useRef(false);
  const completing = useRef<Promise<McpSignInStep<unknown>> | null>(null);
  const deadline = useRef<number | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases the native callback listener when the dialog's owner unmounts
  useEffect(
    () => () => {
      attempt.current += 1;
      authorization.current = null;
      cancelCallback(listening.current);
      listening.current = null;
      receiving.current = null;
    },
    [],
  );

  const close = () => {
    setActive(null);
    attempt.current += 1;
    authorization.current = null;
    cancelCallback(listening.current);
    listening.current = null;
    receiving.current = null;
    completing.current = null;
    deadline.current = null;
    setSignIn(null);
  };
  const expired = () => deadline.current !== null && Date.now() >= deadline.current;
  const expire = () => {
    close();
    setSignIn({ phase: "failed", url: null, message: gt`Sign-in expired. Try again.` });
  };
  const done = () => {
    close();
    toastManager.add({ type: "success", title: gt`Signed in to ${{ server }}` });
  };
  const finishCallback = async (
    url: string,
    callback: string,
    current: number,
  ): Promise<boolean> => {
    // Both paths share one exchange: a queued response matters only if the earlier one failed.
    while (completing.current !== null) {
      const result = await completing.current;
      if (current !== attempt.current || result.ok) return result.ok;
    }
    if (current !== attempt.current) return false;
    if (expired()) {
      expire();
      return false;
    }
    setSignIn({ phase: "finishing", url });
    const flow = active ?? options;
    if (!flow) return false;
    const completion = flow.complete(callback).catch(() => ({
      ok: false as const,
      message: gt`Could not finish sign-in on this computer. Try again.`,
    }));
    completing.current = completion;
    const result = await completion;
    if (current !== attempt.current) return false;
    completing.current = null;
    if (!result.ok) {
      if (expired()) {
        expire();
        return false;
      }
      setSignIn({ phase: "failed", url, message: result.message });
      return false;
    }
    done();
    return true;
  };
  const openSignInPage = async (url: string) => {
    if (expired()) {
      if (completing.current === null) expire();
      return;
    }
    const receive = window.desktopBridge?.receiveMcpAuthCallback;
    if (
      !receive ||
      automaticUnavailable.current ||
      receiving.current === url ||
      !isLoopbackAuthorizationRequest(url)
    ) {
      if (receiving.current === url && completing.current === null) {
        setSignIn({ phase: "waiting", url });
      }
      await ensureLocalApi().shell.openExternal(url);
      return;
    }
    const current = attempt.current;
    receiving.current = url;
    setSignIn({ phase: "waiting", url });
    let openBrowser = true;
    while (current === attempt.current && receiving.current === url) {
      const remaining = (deadline.current ?? Date.now()) - Date.now();
      if (remaining <= 0) {
        expire();
        return;
      }
      listening.current = url;
      const callback = await receive(url, openBrowser, remaining).catch(() => null);
      if (listening.current === url) listening.current = null;
      if (current !== attempt.current || receiving.current !== url) return;
      if (callback === null) {
        receiving.current = null;
        if (expired()) {
          if (completing.current === null) expire();
          return;
        }
        automaticUnavailable.current = true;
        setManual(true);
        if (completing.current === null) {
          setSignIn({
            phase: "failed",
            url,
            message: gt`Could not finish sign-in on this computer. Try again.`,
          });
        }
        return;
      }
      let succeeded = await finishCallback(url, callback, current);
      while (!succeeded && current === attempt.current && completing.current !== null) {
        succeeded = (await completing.current).ok;
      }
      if (succeeded || current !== attempt.current || receiving.current !== url) return;
      // Rearm only after verification fails, without reopening the browser.
      openBrowser = false;
    }
  };
  const begin = useStableCallback(async () => {
    if (!options) return;
    setActive(options);
    authorization.current = null;
    cancelCallback(listening.current);
    listening.current = null;
    receiving.current = null;
    automaticUnavailable.current = false;
    completing.current = null;
    deadline.current = null;
    const current = ++attempt.current;
    const startedAt = Date.now();
    setSignIn({ phase: "starting" });
    setCallbackUrl("");
    setManual(!window.desktopBridge?.receiveMcpAuthCallback);
    setSubmitting(false);
    const result = await options.start().catch(() => ({
      ok: false as const,
      message: gt`Could not finish sign-in on this computer. Try again.`,
    }));
    if (current !== attempt.current) return;
    if (!result.ok) {
      setSignIn({ phase: "failed", url: null, message: result.message });
    } else if (result.value === null) {
      done();
    } else {
      authorization.current = result.value;
      const canReceive =
        Boolean(window.desktopBridge?.receiveMcpAuthCallback) &&
        isLoopbackAuthorizationRequest(result.value);
      // Include setup time so retries stay within the environment's original login lifetime.
      deadline.current = canReceive ? startedAt + MCP_SIGN_IN_TIMEOUT_MS : null;
      setManual(!canReceive);
      setSignIn({ phase: "ready", url: result.value });
      if (canReceive) void openSignInPage(result.value);
    }
  });
  const finish = async (url: string) => {
    if (authorization.current !== url || callbackUrl.trim().length === 0 || submitting) return;
    const current = attempt.current;
    setSubmitting(true);
    await finishCallback(url, callbackUrl.trim(), current);
    if (current === attempt.current) setSubmitting(false);
  };
  const url = signIn !== null && signIn.phase !== "starting" ? signIn.url : null;
  const automatic = !manual && url !== null;

  const dialog = (
    <Dialog
      open={signIn !== null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{gt`Sign in to ${{ server }}`}</DialogTitle>
          <DialogDescription>
            {automatic ? (
              <T>
                Approve access in your browser. This dialog will close automatically when sign-in
                finishes.
              </T>
            ) : (
              <T>
                Approve access in your browser. It then opens a page that may not load: copy that
                page's address and paste it here.
              </T>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {signIn?.phase === "starting" ? (
            <p className="text-sm text-muted-foreground">
              <T>Starting the sign-in…</T>
            </p>
          ) : null}
          {signIn?.phase === "waiting" ? (
            <p role="status" className="text-sm text-muted-foreground">
              <T>Waiting for sign-in…</T>
            </p>
          ) : null}
          {signIn?.phase === "finishing" ? (
            <p role="status" className="text-sm text-muted-foreground">
              <T>Finishing sign-in...</T>
            </p>
          ) : null}
          {url !== null ? (
            <form
              id={formId}
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                void finish(url);
              }}
            >
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    void openSignInPage(url);
                  }}
                >
                  <ExternalLinkIcon aria-hidden />
                  <T>Open sign-in page</T>
                </Button>
                <Button variant="ghost" size="sm" onClick={() => copyToClipboard(url)}>
                  {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
                  <T>Copy link</T>
                </Button>
              </div>
              {automatic ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setManual(true);
                  }}
                >
                  <T>Paste redirect URL instead</T>
                </Button>
              ) : (
                <label className="grid gap-1.5 text-sm">
                  <T>Address of the page your browser opened</T>
                  <Input
                    // Browsers can hide `http://`, which the environment adds back.
                    inputMode="url"
                    autoComplete="off"
                    spellCheck={false}
                    value={callbackUrl}
                    maxLength={16_384}
                    disabled={submitting}
                    onChange={(event) => setCallbackUrl(event.target.value)}
                  />
                </label>
              )}
            </form>
          ) : null}
          {signIn?.phase === "failed" ? (
            <p role="alert" className="mt-3 text-sm text-destructive-foreground">
              {signIn.message}
            </p>
          ) : null}
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" onClick={close}>
            <T>Cancel</T>
          </Button>
          {automatic ? null : url === null && signIn?.phase === "failed" ? (
            <Button onClick={() => void begin()}>
              <T>Try again</T>
            </Button>
          ) : (
            <Button
              type="submit"
              form={formId}
              disabled={url === null || submitting || callbackUrl.trim().length === 0}
            >
              <T>Finish sign-in</T>
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );

  return { begin, dialog };
}
