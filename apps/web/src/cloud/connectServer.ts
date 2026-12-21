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
const SetupLinks = Schema.Struct({
  guide: Schema.optionalKey(publicLink),
  deployment: Schema.optionalKey(publicLink),
  download: Schema.optionalKey(publicLink),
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

const safeConnectThread = /^[a-zA-Z0-9_:-]+$/u;

export function legacyConnectLocation(hash: string) {
  const params = new URLSearchParams(hash);
  const service = params.get("service");
  const host = params.get("host");
  if (!service || !host) return null;
  const thread = params.get("thread");
  return { service, host, thread: thread && safeConnectThread.test(thread) ? thread : null };
}

export type ConnectResumeLocation = {
  readonly service: string;
  readonly host: string;
  readonly thread: string | null;
};
export type ConnectResume = true | ConnectResumeLocation;
export type ConnectAuthDestination =
  | {
      readonly to: "/connect-services";
      readonly state: { readonly resumeConnect: ConnectResume };
    }
  | { readonly to: string; readonly state?: undefined };

const connectReturnIntentKeyPrefix = "kode-connect-web:login-destination:";

const ConnectResumeLocationSchema = Schema.Struct({
  service: Schema.NonEmptyString,
  host: Schema.NonEmptyString,
  thread: Schema.optionalKey(Schema.NullOr(Schema.NonEmptyString)),
});
const isConnectResumeLocation = Schema.is(ConnectResumeLocationSchema);
const StoredConnectReturnIntent = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("resume"),
    resumeConnect: Schema.Union([Schema.Literal(true), ConnectResumeLocationSchema]),
  }),
  Schema.Struct({
    kind: Schema.Literal("path"),
    pathname: Schema.NonEmptyString,
  }),
]);
type StoredConnectReturnIntent = typeof StoredConnectReturnIntent.Type;
const isStoredConnectReturnIntent = Schema.is(StoredConnectReturnIntent);

function normalizeConnectResume(value: unknown): ConnectResume | null {
  if (value === true) return true;
  if (!isConnectResumeLocation(value)) return null;
  const thread = value.thread ?? null;
  if (thread !== null && !safeConnectThread.test(thread)) return null;
  return { service: value.service, host: value.host, thread };
}

function allowlistedInAppPathname(pathname: string): string | null {
  if (!pathname.startsWith("/")) return null;
  try {
    const url = new URL(pathname, "https://connect.invalid");
    if (url.origin !== "https://connect.invalid") return null;
    const normalized = url.pathname;
    if (
      !normalized.startsWith("/") ||
      normalized.startsWith("//") ||
      normalized.includes("\\") ||
      normalized === "/connect-callback" ||
      normalized.startsWith("/connect-callback/")
    ) {
      return null;
    }
    return normalized;
  } catch {
    return null;
  }
}

function resolveConnectReturnIntent(instanceId: string): StoredConnectReturnIntent | null {
  const resume = normalizeConnectResume(window.history.state?.resumeConnect);
  if (resume === true || (resume !== null && resume.service === instanceId)) {
    return { kind: "resume", resumeConnect: resume };
  }
  const pathname = allowlistedInAppPathname(window.location.pathname);
  return pathname ? { kind: "path", pathname } : null;
}

export function rememberConnectDestination(instanceId: string, state: string) {
  if (!state) return;
  const intent = resolveConnectReturnIntent(instanceId);
  if (!intent) return;
  try {
    sessionStorage.setItem(`${connectReturnIntentKeyPrefix}${state}`, JSON.stringify(intent));
  } catch {
    // A full tab store should not prevent sign-in.
  }
}

export function takeConnectDestination(callbackUrl: string): ConnectAuthDestination | null {
  let state: string | null;
  try {
    state = new URL(callbackUrl).searchParams.get("state");
  } catch {
    return null;
  }
  if (!state) return null;
  const key = `${connectReturnIntentKeyPrefix}${state}`;
  let saved: string | null;
  try {
    saved = sessionStorage.getItem(key);
  } catch {
    return null;
  }
  if (!saved) return null;
  try {
    sessionStorage.removeItem(key);
  } catch {
    // A storage failure should not block callback handling.
  }
  let value: unknown;
  try {
    value = JSON.parse(saved);
  } catch {
    return null;
  }
  if (!isStoredConnectReturnIntent(value)) return null;
  if (value.kind === "path") {
    const pathname = allowlistedInAppPathname(value.pathname);
    return pathname ? { to: pathname } : null;
  }
  const resume = normalizeConnectResume(value.resumeConnect);
  if (resume === null) return null;
  return { to: "/connect-services", state: { resumeConnect: resume } };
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
