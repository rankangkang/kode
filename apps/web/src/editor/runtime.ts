export async function loadEditorHtml() {
  return (await import("virtual:kode-editor")).default;
}

export function mountEditor(
  frame: HTMLIFrameElement,
  html: string,
  onReady: (port: MessagePort) => void,
  onFailure: () => void,
) {
  const nonce = crypto.getRandomValues(new Uint32Array(4)).join("-");
  const locale = JSON.stringify(
    (document.documentElement.lang || navigator.language).replace(/[^A-Za-z0-9-]/g, ""),
  );
  let channel: MessagePort | undefined;
  // The port belongs to this srcdoc document. Navigating the frame cannot inherit it.
  const connect = (event: MessageEvent) => {
    if (
      event.source !== frame.contentWindow ||
      event.origin !== "null" ||
      event.data !== nonce ||
      !event.ports[0]
    )
      return;
    window.removeEventListener("message", connect);
    channel = event.ports[0];
    channel.onmessage = ({ data }) => {
      if (data?.type === "activationFailed") {
        dispose();
        onFailure();
        return;
      }
      if (data?.type !== "ready" || !channel) return;
      clearTimeout(timer);
      channel.onmessage = null;
      onReady(channel);
    };
  };
  const dispose = () => {
    clearTimeout(timer);
    window.removeEventListener("message", connect);
    channel?.close();
  };
  const timer = window.setTimeout(() => {
    dispose();
    onFailure();
  }, 10000);
  window.addEventListener("message", connect);
  frame.setAttribute("sandbox", "allow-scripts");
  frame.referrerPolicy = "no-referrer";
  frame.srcdoc = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; worker-src blob:; form-action 'none'; base-uri 'none'"><script>const channel = new MessageChannel(); window.kodeReader = channel.port1; window.kodeReaderLocale = ${locale}; addEventListener('error',()=>channel.port1.postMessage({type:'activationFailed'}),{once:true}); parent.postMessage('${nonce}', '*', [channel.port2]);</script>${html}`;
  return dispose;
}
