import { describe, expect, it, vi } from "vite-plus/test";
import {
  draftScope,
  readDraft,
  updateDraft,
  finishDraftSend,
  retainDraftScopes,
  type ComposerDraft,
} from "./drafts";

const sent: ComposerDraft = { text: "first message", revision: 1, attachments: [] };
describe("remote composer drafts", () => {
  it("only clears the text version and attachments that the host acknowledged", () => {
    expect(finishDraftSend(sent, sent).text).toBe("");
    expect(finishDraftSend({ ...sent, text: "next message", revision: 2 }, sent).text).toBe(
      "next message",
    );
    expect(finishDraftSend({ ...sent, revision: 3 }, sent).text).toBe("first message");
  });
  it("keeps a newly attached file when a previous send of the same filename finishes", () => {
    const file = new File(["draft"], "notes.txt", { type: "text/plain" });
    const attachment = {
      type: "file" as const,
      file,
      name: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
    };
    const uploaded = { ...sent, attachments: [{ id: "old", attachment }] };
    const newlyAttached = { id: "new", attachment };
    const current = { ...sent, attachments: [...uploaded.attachments, newlyAttached] };
    expect(finishDraftSend(current, uploaded).attachments).toEqual([newlyAttached]);
  });
  it("isolates drafts by account and host, retaining them across directory reloads but clearing sign-out", () => {
    const data = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
      removeItem: (key: string) => data.delete(key),
      key: (i: number) => [...data.keys()][i] ?? null,
      get length() {
        return data.size;
      },
    });
    try {
      const alice = { id: "service", generation: 1, account: { subject: "alice" } };
      const bob = { ...alice, account: { subject: "bob" } };
      const scope = draftScope(alice, "host-a");
      updateDraft(scope, "thread", () => sent);
      expect(readDraft(draftScope(alice, "host-b"), "thread").text).toBe("");
      expect(readDraft(draftScope(bob, "host-a"), "thread").text).toBe("");
      retainDraftScopes(new Set([draftScope(alice, "")]));
      expect(readDraft(scope, "thread").text).toBe("first message");
      retainDraftScopes(new Set([draftScope(bob, "")]));
      expect(readDraft(scope, "thread").text).toBe("");
      expect(data.size).toBe(0);
    } finally {
      retainDraftScopes(new Set());
      vi.unstubAllGlobals();
    }
  });
});
