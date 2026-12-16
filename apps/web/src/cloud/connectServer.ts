import { parseKodeConnectReference } from "@t3tools/contracts/kode-connect";
import * as Schema from "effect/Schema";

export const isConnectServerBuild = import.meta.env.MODE === "connect-server";

// Keep the bundled client's catalog and non-extractable proof keys together across upgrades.
export const connectStorageNamespace = isConnectServerBuild ? "kode-connect-web" : "t3code";

const publicLink = Schema.String.check(
  Schema.makeFilter((value) => {
    const url = URL.parse(value);
    return url?.protocol === "https:" && !url.username && !url.password;
  }),
);
const DesktopDownloads = Schema.Struct({
  version: Schema.NonEmptyString,
  versions: Schema.optionalKey(
    Schema.Struct({
      macArm64: Schema.optionalKey(Schema.NonEmptyString),
      macIntel: Schema.optionalKey(Schema.NonEmptyString),
      windowsX64: Schema.optionalKey(Schema.NonEmptyString),
      windowsArm64: Schema.optionalKey(Schema.NonEmptyString),
    }),
  ),
  macArm64: Schema.optionalKey(publicLink),
  macIntel: Schema.optionalKey(publicLink),
  windowsX64: Schema.optionalKey(publicLink),
  windowsArm64: Schema.optionalKey(publicLink),
});
const SetupLinks = Schema.Struct({
  guide: Schema.optionalKey(publicLink),
  deployment: Schema.optionalKey(publicLink),
  stable: Schema.optionalKey(DesktopDownloads),
  desktop: Schema.optionalKey(DesktopDownloads),
});
export type SetupLinks = typeof SetupLinks.Type;
const isSetupLinks = Schema.is(SetupLinks);

export async function loadDefaultService() {
  if (window.location.protocol !== "https:") return null;
  try {
    const response = await fetch("/config.json", {
      cache: "no-store",
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return null;
    const config: unknown = await response.json();
    if (
      !config ||
      typeof config !== "object" ||
      !("defaultService" in config) ||
      typeof config.defaultService !== "string"
    ) {
      return null;
    }
    const reference = parseKodeConnectReference(config.defaultService);
    if (!reference || reference.origin !== config.defaultService) return null;
    const sameOrigin = reference.origin === window.location.origin;
    return {
      origin: reference.origin,
      sameOrigin,
      ...(sameOrigin && "setupLinks" in config && isSetupLinks(config.setupLinks)
        ? { setupLinks: config.setupLinks }
        : {}),
    };
  } catch {
    return null;
  }
}

export function legacyConnectLocation(hash: string) {
  const params = new URLSearchParams(hash);
  const service = params.get("service");
  const host = params.get("host");
  if (!service || !host) return null;
  const thread = params.get("thread");
  return { service, host, thread: thread && /^[a-zA-Z0-9_:-]+$/u.test(thread) ? thread : null };
}

const loginDestinationKey = "kode-connect-web:login-destination";

const isConversationDestination = Schema.is(
  Schema.Struct({
    service: Schema.NonEmptyString,
    host: Schema.NonEmptyString,
    thread: Schema.NonEmptyString,
  }),
);

export function rememberConnectDestination(instanceId: string, state: string) {
  const resume: unknown = window.history.state?.resumeConnect;
  if (!isConversationDestination(resume) || resume.service !== instanceId) return;
  try {
    sessionStorage.setItem(
      loginDestinationKey,
      new URLSearchParams({
        state,
        service: resume.service,
        host: resume.host,
        thread: resume.thread,
      }).toString(),
    );
  } catch {
    // A full tab store should not prevent sign-in.
  }
}

export function takeConnectDestination(callbackUrl: string) {
  const state = new URL(callbackUrl).searchParams.get("state");
  if (!state) return null;
  const saved = sessionStorage.getItem(loginDestinationKey);
  if (!saved || new URLSearchParams(saved).get("state") !== state) return null;
  sessionStorage.removeItem(loginDestinationKey);
  const resume = legacyConnectLocation(saved);
  if (!resume?.thread) return null;
  const { service, host, thread } = resume;
  return "/#" + new URLSearchParams({ service, host, thread });
}

const draftPrefix = "kode-connect-web:draft:";
const decodeDraftKey = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Tuple([
      Schema.fromJsonString(
        Schema.Tuple([Schema.String, Schema.NonEmptyString, Schema.String, Schema.String]),
      ),
      Schema.String,
    ]),
  ),
);
const decodeDraft = Schema.decodeSync(
  Schema.fromJsonString(Schema.Struct({ text: Schema.String })),
);

// Old drafts were scoped to a tab and a runtime generation. The latter changes on every reload.
export function readLegacyConnectDraft(
  storage: Storage,
  instanceId: string,
  subject: string,
  environmentId: string,
  threadId: string,
) {
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (!key?.startsWith(draftPrefix)) continue;
    try {
      const suffix = key.slice(draftPrefix.length);
      const [[service, , account, host], thread] = decodeDraftKey(suffix);
      if (
        service !== instanceId ||
        account !== subject ||
        host !== environmentId ||
        thread !== threadId
      )
        continue;
      const marker = "kode-connect-web:restored:" + suffix;
      if (storage.getItem(marker)) continue;
      const { text } = decodeDraft(storage.getItem(key) ?? "null");
      if (text.trim()) return { marker, text };
    } catch {
      // A corrupt entry must not prevent opening the thread or recovering another draft.
    }
  }
  return null;
}
