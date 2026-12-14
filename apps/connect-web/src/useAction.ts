import { useState, useRef } from "react";
function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
export function useAction() {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  async function act(action: () => Promise<unknown>) {
    if (pending.current) return;
    pending.current = true;
    setError("");
    setBusy(true);
    try {
      await action();
      return true;
    } catch (error) {
      setError(errorText(error));
      return false;
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return { error, busy, act };
}
