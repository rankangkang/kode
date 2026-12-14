import { useEffect, useRef, useState } from "react";
import { useGT, T } from "gt-react";
import { Button } from "@t3tools/client-ui/button";
import { Mic, MicOff } from "lucide-react";
import type { ServerProvider } from "@t3tools/contracts";
import {
  getProviderSkillsForSlashMenu,
  getProviderSlashCommandsForSlashMenu,
  resolveProviderSkillsForCwd,
  resolveProviderSlashCommandsForCwd,
} from "@t3tools/client-runtime/providerSkills";

type Recognition = {
  lang: string;
  onresult: (event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
  onerror: () => void;
  onend: () => void;
  abort: () => void;
  start: () => void;
  stop: () => void;
};
type RecognitionConstructor = new () => Recognition;
const speech = window as Window & {
  SpeechRecognition?: RecognitionConstructor;
  webkitSpeechRecognition?: RecognitionConstructor;
};
const BrowserSpeech = speech.SpeechRecognition ?? speech.webkitSpeechRecognition;
export function Dictation({ append }: { append: (words: string) => void }) {
  const gt = useGT();
  const mic = useRef<Recognition | null>(null);
  const [active, setActive] = useState(false);
  const [failed, setFailed] = useState(false);
  // A microphone session belongs to this composer only.
  useEffect(
    () => () => {
      const current = mic.current;
      mic.current = null;
      current?.abort();
    },
    [],
  );
  if (!BrowserSpeech) return null;
  const label = active ? gt`Stop dictation` : gt`Dictate with your browser`;
  return (
    <>
      <Button
        type="button"
        aria-label={label}
        title={label}
        variant={active ? "destructive" : "ghost-muted"}
        size="icon-xl"
        onClick={() => {
          if (mic.current) {
            mic.current.stop();
            return;
          }
          const recognition = new BrowserSpeech();
          recognition.lang = navigator.language;
          mic.current = recognition;
          recognition.onresult = (event) => {
            const words = event.results[0]?.[0]?.transcript;
            if (mic.current === recognition && words) append(words);
          };
          recognition.onerror = () => {
            if (mic.current === recognition) setFailed(true);
          };
          recognition.onend = () => {
            if (mic.current === recognition) {
              setActive(false);
              mic.current = null;
            }
          };
          setFailed(false);
          try {
            recognition.start();
            setActive(true);
          } catch {
            setFailed(true);
            mic.current = null;
          }
        }}
      >
        {active ? <MicOff /> : <Mic />}
      </Button>
      {failed && (
        <button
          type="button"
          onClick={() => setFailed(false)}
          className="text-caption text-danger-foreground"
        >
          <T>Mic unavailable</T>
        </button>
      )}
    </>
  );
}
export function CommandMenu({
  text,
  provider,
  cwd,
  onPick,
  plan,
}: {
  text: string;
  provider: ServerProvider | undefined;
  cwd: string;
  onPick: (choice: string) => void;
  plan: boolean;
}) {
  const gt = useGT();
  if (!/^\/[^\s]*$/.test(text)) return null;
  const skills = provider
    ? getProviderSkillsForSlashMenu(resolveProviderSkillsForCwd(provider, cwd), true)
    : [];
  const commands = provider
    ? getProviderSlashCommandsForSlashMenu(
        resolveProviderSlashCommandsForCwd(provider, cwd),
        skills,
        provider.driver,
      )
    : [];
  const items = [
    { name: "model", description: gt`Model and reasoning settings`, value: "/model" },
    { name: "plan", description: plan ? gt`Leave plan mode` : gt`Plan mode`, value: "/plan" },
    ...commands.map((cmd) => ({
      name: cmd.name.replace(/^\//, ""),
      description: cmd.description,
      value: "/" + cmd.name.replace(/^\//, "") + " ",
    })),
    ...skills.map((skill) => ({
      name: skill.name,
      description: skill.shortDescription ?? skill.description,
      value: (skill.userInvocationOnly ? "/" : "$") + skill.name + " ",
    })),
  ]
    .filter((item) => item.name.toLowerCase().includes(text.slice(1).toLowerCase()))
    .slice(0, 30);
  if (!items.length) return null;
  return (
    <div className="mb-2 max-h-48 overflow-auto rounded-2xl border border-border bg-grouped-card p-1 shadow-md">
      {items.map((item) => (
        <button
          key={item.value}
          type="button"
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => onPick(item.value)}
          className="flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-xl px-3 text-left hover:bg-row-hover"
        >
          <strong className="text-footnote">/{item.name}</strong>
          <span className="truncate text-caption text-foreground-muted">{item.description}</span>
        </button>
      ))}
    </div>
  );
}
