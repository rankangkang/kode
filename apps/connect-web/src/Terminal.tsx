import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { T, useGT } from "gt-react";
import { Button } from "@t3tools/client-ui/button";
import { type EnvironmentId, type ThreadId } from "@t3tools/contracts";
import { createTerminalEnvironmentAtoms } from "@t3tools/client-runtime/state/terminal";
import {
  INITIAL_TERMINAL_OUTPUT_CURSOR,
  readTerminalOutputUpdate,
} from "@t3tools/client-runtime/state/terminal-output";
import { registry, run, runtime } from "./runtime";
import { useAction } from "./useAction";

const terminals = createTerminalEnvironmentAtoms(runtime);
const terminalId = "connect-web";

type ShellProps = {
  environmentId: EnvironmentId;
  cwd: string;
  threadId: ThreadId;
  close: () => void;
};
export default function Shell(props: ShellProps) {
  const [generation, setGeneration] = useState(0);
  return (
    <TerminalSession key={generation} {...props} restart={() => setGeneration((n) => n + 1)} />
  );
}

function TerminalSession({
  restart,
  environmentId,
  cwd,
  threadId,
  close,
}: {
  environmentId: EnvironmentId;
  cwd: string;
  threadId: ThreadId;
  close: () => void;
  restart: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const control = useRef<(key: string) => void>(() => {});
  const a = useAction();
  const gt = useGT();
  const [error, setError] = useState("");
  const [ended, setEnded] = useState(false);

  const failure = gt`Terminal disconnected. Reopen the terminal to reconnect.`;
  // Keep the PTY attached only while this dialog is mounted. Closing the view leaves the shell running.
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const term = new Terminal({
      fontSize: 13,
      cursorBlink: false,
      scrollback: 3000,
      allowProposedApi: false,
      theme: { background: "#101114" },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    fit.fit();
    let active = true;
    let ready = false;
    const target = { threadId, terminalId };
    const attachment = terminals.attach({
      environmentId,
      input: { ...target, cwd, cols: term.cols, rows: term.rows, restartIfNotRunning: true },
    });
    const failed = () => {
      if (active) {
        ready = false;
        setError(failure);
      }
    };
    let cursor = INITIAL_TERMINAL_OUTPUT_CURSOR;
    const detach = registry.subscribe(
      attachment,
      (state) => {
        if (state._tag === "Failure") {
          failed();
          return;
        }
        if (state._tag !== "Success") return;
        const buffer = state.value;
        ready = buffer.status === "running";
        setEnded(buffer.status === "exited" || buffer.status === "closed");
        setError(buffer.error ?? "");
        const update = readTerminalOutputUpdate(buffer.output, cursor);
        cursor = update.cursor;
        if (update.type === "reset") term.reset();
        if (update.type !== "none") term.write(update.data);
      },
      { immediate: true },
    );
    let sending = Promise.resolve();
    const send = (data: string) => {
      if (!ready) return;
      sending = sending
        .then(async () => {
          if (active && ready)
            await run(terminals.write, { environmentId, input: { ...target, data } });
        })
        .catch(failed);
    };
    control.current = send;
    const input = term.onData(send);
    const resize = term.onResize((grid) => {
      if (ready)
        void run(terminals.resize, { environmentId, input: { ...target, ...grid } }).catch(failed);
    });
    const observer = new ResizeObserver(() => fit.fit());
    observer.observe(el);
    term.focus();
    return () => {
      active = false;
      detach();
      observer.disconnect();
      input.dispose();
      resize.dispose();
      term.dispose();
    };
  }, [environmentId, threadId, cwd, failure]);
  return (
    <div className="flex h-full flex-col gap-2">
      <p className="truncate text-caption text-foreground-muted">{cwd}</p>
      <div className="min-h-0 flex-1 rounded-xl bg-[#101114] p-2">
        <div className="h-full" ref={host} />
      </div>
      {(error || a.error) && <p role="alert">{error || a.error}</p>}
      <div className="flex flex-wrap items-center gap-1">
        {ended || error ? (
          <Button
            size="sm-touch"
            onClick={() => {
              setEnded(false);
              setError("");
              restart();
            }}
          >
            <T>Reconnect</T>
          </Button>
        ) : (
          <>
            {Object.entries({
              "Ctrl C": "\x03",
              Tab: "\t",
              Esc: "\x1b",
              "↑": "\x1b[A",
              "↓": "\x1b[B",
            }).map(([name, key]) => (
              <Button
                key={name}
                variant="secondary"
                size="sm-touch"
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => control.current(key)}
              >
                {name}
              </Button>
            ))}
            <Button
              variant="ghost-destructive"
              disabled={a.busy}
              size="sm-touch"
              onClick={() =>
                void a.act(async () => {
                  await run(terminals.close, { environmentId, input: { threadId, terminalId } });
                  close();
                })
              }
            >
              <T>End terminal</T>
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
