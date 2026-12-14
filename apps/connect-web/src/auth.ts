// oxlint-disable effecttsgo/crypto-random-uuid -- The hosted client runs in a secure browser context with Web Crypto.
import { connect, run } from "./runtime";
import { m } from "./i18n/messages";
import { msg } from "gt-react";
const ownerKey = "kode-connect-web:oauth-owner";
export function owner() {
  let value = sessionStorage.getItem(ownerKey);
  if (!value) {
    value = crypto.randomUUID();
    sessionStorage.setItem(ownerKey, value);
  }
  return value;
}
export async function receiveLogin() {
  if (location.pathname !== "/connect-callback") return;
  const callbackUrl = location.href;
  history.replaceState(null, "", "/");
  const ownerId = sessionStorage.getItem(ownerKey);
  if (!ownerId) throw new Error(m(msg("Return to the original browser tab and sign in again.")));
  await run(connect.finishLogin, { ownerId, callbackUrl });
}
