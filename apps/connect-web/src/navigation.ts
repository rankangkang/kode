import { useSyncExternalStore } from "react";
import { ThreadId } from "@t3tools/contracts";

const subscribe = (changed: () => void) => {
  window.addEventListener("hashchange", changed);
  return () => window.removeEventListener("hashchange", changed);
};
export function useNavigation() {
  const hash = useSyncExternalStore(subscribe, () => location.hash);
  const params = new URLSearchParams(hash.slice(1));
  return {
    service: params.get("service"),
    host: params.get("host"),
    project: params.get("project") ?? "",
    thread: params.get("thread") ? ThreadId.make(params.get("thread")!) : null,
  };
}
export function navigate(
  route: { service: string; host: string; project?: string; thread?: ThreadId | null } | null,
) {
  const params = new URLSearchParams();
  if (route) {
    params.set("service", route.service);
    params.set("host", route.host);
    if (route.project) params.set("project", route.project);
    if (route.thread) params.set("thread", route.thread);
  }
  location.hash = params.toString();
}
