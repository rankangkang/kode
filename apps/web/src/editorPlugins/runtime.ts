import type { EditorPluginPackage } from "@t3tools/contracts";

export function mountReader(
  frame: HTMLIFrameElement,
  pkg: EditorPluginPackage,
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
      if (
        data?.type === "activationFailed" ||
        (data?.type === "ready" && data.apiVersion !== pkg.manifest.apiVersion)
      ) {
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
  frame.srcdoc = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; worker-src blob:; form-action 'none'; base-uri 'none'"><script>const channel = new MessageChannel(); window.kodeReader = channel.port1; window.kodeReaderLocale = ${locale}; addEventListener('error',()=>channel.port1.postMessage({type:'activationFailed'}),{once:true}); parent.postMessage('${nonce}', '*', [channel.port2]);</script>${pkg.html}`;
  return dispose;
}

export function verifyReader(pkg: EditorPluginPackage): Promise<void> {
  return new Promise((resolve, reject) => {
    const frame = document.createElement("iframe");
    frame.hidden = true;
    const finish = (success: boolean) => {
      dispose();
      frame.remove();
      if (success) resolve();
      else reject(new Error("Reader activation failed"));
    };
    const dispose = mountReader(
      frame,
      pkg,
      () => finish(true),
      () => finish(false),
    );
    document.body.appendChild(frame);
  });
}
