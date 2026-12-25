import type { HttpQuotaAccount } from "@t3tools/contracts/providerUsageLimits";
import { safeHttpUrl } from "@t3tools/shared/usageLimits";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import * as HttpClientError from "effect/http/HttpClientError";

export function sanitizeHttpQuotaAccounts(accounts: ReadonlyArray<HttpQuotaAccount>) {
  return accounts.map((account) => {
    const { externalUrl, ...rest } = account;
    return externalUrl !== undefined && safeHttpUrl(externalUrl) === undefined ? rest : account;
  });
}

// Responses can contain credentials, so only a safe failure category reaches clients.
export function describeHttpQuotaFailure(error: unknown): string {
  if (Cause.isTimeoutError(error)) return "The HTTP quota source timed out.";
  if (error instanceof HttpClientError.DecodeError) {
    return "The HTTP quota source returned an invalid response.";
  }
  if (HttpClientError.isHttpClientError(error)) {
    const reason = error.reason;
    if (reason._tag === "StatusCodeError") {
      const status = reason.response.status;
      if (status === 401 || status === 403) {
        return "The HTTP quota source rejected its bearer token.";
      }
      if (status === 429) return "The HTTP quota source is rate limited.";
      if (status >= 500) return "The HTTP quota source is temporarily unavailable.";
      return `The HTTP quota source answered with HTTP ${status}.`;
    }
    if (reason._tag === "TransportError") {
      return "Could not connect to the HTTP quota source.";
    }
    if (reason._tag === "DecodeError") {
      return "The HTTP quota source returned an invalid response.";
    }
  }
  if (Schema.isSchemaError(error)) return "The HTTP quota source returned an invalid response.";
  return "Could not read the HTTP quota source.";
}
