import { useState } from "react";
import { userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import type { ChatComposerHandle } from "./ChatComposer";
import { BackgroundThreadContext, HiddenThreadContext } from "./backgroundThread";
import { SelectionQuoteContext } from "~/lib/selectionQuote";
import { SelectionQuoteOverlay, TextSelectionQuoteSurface } from "./SelectionQuoteActions";

it("quotes side chat text into its own composer but dismisses the action when hidden", async () => {
  const addMain = vi.fn(() => true);
  const addSide = vi.fn(() => true);
  function Workspace({ hidden }: { hidden: boolean }) {
    const [main, setMain] = useState<HTMLElement | null>(null);
    const [side, setSide] = useState<HTMLElement | null>(null);
    return (
      <SelectionQuoteContext
        value={{
          owner: "main",
          composer: { current: { addSelectionQuote: addMain } as unknown as ChatComposerHandle },
        }}
      >
        <div ref={setMain}>
          <BackgroundThreadContext value>
            <HiddenThreadContext value={hidden}>
              <SelectionQuoteContext
                value={{
                  owner: "side",
                  composer: {
                    current: { addSelectionQuote: addSide } as unknown as ChatComposerHandle,
                  },
                }}
              >
                <div ref={setSide} data-side-chat-pane>
                  <TextSelectionQuoteSurface label="Plan" source="plan">
                    <p>selection</p>
                  </TextSelectionQuoteSurface>
                </div>
                <SelectionQuoteOverlay root={side} />
              </SelectionQuoteContext>
            </HiddenThreadContext>
          </BackgroundThreadContext>
        </div>
        <SelectionQuoteOverlay root={main} />
      </SelectionQuoteContext>
    );
  }
  await using screen = await render(<Workspace hidden={false} />);
  const word = () => screen.container.querySelector("p")!;
  const action = () => document.querySelector("[data-selection-quote-action]");
  await userEvent.dblClick(word());
  await vi.waitFor(() => expect(action()).not.toBeNull());
  await screen.rerender(<Workspace hidden />);
  expect(action()).toBeNull();
  await screen.rerender(<Workspace hidden={false} />);
  document.getSelection()?.removeAllRanges();
  await userEvent.dblClick(word());
  await vi.waitFor(() => expect(action()).not.toBeNull());
  await userEvent.click(action()!);
  expect(addMain).not.toHaveBeenCalled();
  expect(addSide).toHaveBeenCalledWith("side", {
    kind: "excerpt",
    selection: { kind: "excerpt", label: "Plan", source: "plan" },
    text: "selection",
  });
});
