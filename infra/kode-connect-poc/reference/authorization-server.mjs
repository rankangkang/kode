// The controlled P1 authorization server uses the standard, OpenID-certified oidc-provider.
// Only test employee authentication/consent is supplied here, not an OAuth implementation.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttps from "node:https";
import { Provider, errors } from "oidc-provider";
import { generateKeyPair, exportJWK } from "jose";

const { randomBytes, timingSafeEqual } = NodeCrypto;
const { readFileSync } = NodeFS;
const { createServer } = NodeHttps;

const config = JSON.parse(readFileSync(process.argv[2], "utf8"));
const scopes = ["environments:read", "environments:connect", "host-links:write"];
const publicClients = config.publicClients ?? [
  {
    client_id: "kode-cli",
    application_type: "native",
    redirect_uris: [config.redirectUri],
  },
];
const allowedOrigins = new Set(config.allowedWebOrigins ?? []);
const publicClientIds = new Set(publicClients.map((client) => client.client_id));
const accounts = () => JSON.parse(readFileSync(config.accountsPath, "utf8")).accounts;
const { privateKey } = await generateKeyPair("RS256", { extractable: true });
const jwk = { ...(await exportJWK(privateKey)), kid: "p1-test-as", use: "sig", alg: "RS256" };
const provider = new Provider(config.issuer, {
  jwks: { keys: [jwk] },
  clients: [
    ...publicClients.map((client) => ({
      ...client,
      client_name: "Kode Connect test",
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      dpop_bound_access_tokens: true,
    })),
    {
      client_id: "connect-resource",
      client_secret: config.introspectionSecret,
      token_endpoint_auth_method: "client_secret_basic",
      grant_types: [],
      response_types: [],
      redirect_uris: [],
    },
  ],
  clientBasedCORS: (_ctx, origin, client) =>
    allowedOrigins.has(origin) && publicClientIds.has(client.clientId),
  cookies: { keys: [randomBytes(32).toString("hex")] },
  pkce: { required: () => true },
  features: {
    devInteractions: { enabled: false },
    dPoP: { enabled: true, nonceSecret: randomBytes(32), requireNonce: () => true },
    introspection: {
      enabled: true,
      allowedPolicy: (_ctx, client, token) =>
        client.clientId === "connect-resource" && token.kind === "AccessToken",
    },
    revocation: { enabled: true },
    resourceIndicators: {
      enabled: true,
      defaultResource: () => config.origin,
      useGrantedResource: () => true,
      getResourceServerInfo: (_ctx, resource, client) => {
        if (resource !== config.origin || !publicClientIds.has(client.clientId))
          throw new errors.InvalidTarget();
        return {
          scope: scopes.join(" "),
          audience: config.origin,
          accessTokenFormat: "opaque",
          accessTokenTTL: 300,
        };
      },
    },
  },
  rotateRefreshToken: true,
  findAccount: (_ctx, id) =>
    accounts()[id]?.enabled ? { accountId: id, claims: async () => ({ sub: id }) } : undefined,
  interactions: { url: (_ctx, interaction) => "/interaction/" + interaction.uid },
});
let nonceChallenges = 0,
  logins = 0;
provider.on("grant.error", (_ctx, error) => {
  if (error.error === "use_dpop_nonce" || error.message === "use_dpop_nonce") nonceChallenges++;
});
function employeeCredentials(req) {
  const match = /^Basic ([A-Za-z0-9+/=]+)$/.exec(req.headers.authorization ?? "");
  if (!match) return undefined;
  const text = Buffer.from(match[1], "base64").toString("utf8");
  const colon = text.indexOf(":");
  if (colon < 0) return undefined;
  const user = text.slice(0, colon),
    supplied = Buffer.from(text.slice(colon + 1));
  const account = accounts()[user];
  if (!account?.enabled) return undefined;
  const known = Buffer.from(account.testPassword);
  return supplied.length === known.length && timingSafeEqual(supplied, known) ? user : undefined;
}
const callback = provider.callback();
const server = createServer(
  { key: readFileSync(config.tlsKey), cert: readFileSync(config.tlsCert) },
  (req, res) => {
    const requestOrigin = req.headers.origin;
    if (requestOrigin && requestOrigin !== config.issuer) {
      if (!allowedOrigins.has(requestOrigin)) {
        res.writeHead(403).end();
        return;
      }
      res.setHeader("access-control-allow-origin", requestOrigin);
      res.setHeader("vary", "Origin");
      res.setHeader("access-control-expose-headers", "dpop-nonce, www-authenticate");
      if (req.method === "OPTIONS") {
        res
          .writeHead(204, {
            "access-control-allow-methods": "GET, POST, OPTIONS",
            "access-control-allow-headers": "content-type, dpop, authorization, traceparent, b3",
          })
          .end();
        return;
      }
    }
    if (req.url === "/.well-known/oauth-authorization-server") {
      // The implementation publishes OIDC metadata with the RFC 8414 fields at its OIDC path.
      // Publish the exact same metadata at the OAuth well-known URI.
      req.url = "/.well-known/openid-configuration";
    }
    if (!req.url?.startsWith("/interaction/")) return callback(req, res);
    void (async () => {
      const details = await provider.interactionDetails(req, res);
      if (details.prompt.name === "login") {
        let accountId = employeeCredentials(req);
        if (!accountId && config.browserLogin) {
          if (req.method === "GET") {
            // oidc-provider validated this client's redirect before creating the interaction.
            const callback = new URL(details.params.redirect_uri);
            res
              .writeHead(200, {
                "content-type": "text/html; charset=utf-8",
                "cache-control": "no-store",
                "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${callback.href}; frame-ancestors 'none'`,
              })
              .end(
                '<!doctype html><title>Isolated Connect sign-in</title><main style="margin:40px;font-family:system-ui"><h1>Isolated Connect sign-in</h1><form method="post"><label>Account <input name="account" autocomplete="username" required></label><br><label>Password <input name="password" type="password" autocomplete="current-password" required></label><br><button>Sign in</button></form></main>',
              );
            return;
          }
          if (req.method === "POST" && req.headers.origin === config.issuer) {
            const chunks = [];
            let size = 0;
            for await (const chunk of req) {
              size += chunk.length;
              if (size > 4096) {
                res.writeHead(413).end();
                return;
              }
              chunks.push(chunk);
            }
            const form = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
            req.headers.authorization =
              "Basic " +
              Buffer.from(form.get("account") + ":" + form.get("password")).toString("base64");
            accountId = employeeCredentials(req);
          }
        }
        if (!accountId) {
          res.writeHead(401, {
            "www-authenticate": 'Basic realm="Isolated Kode P1 employee"',
            "cache-control": "no-store",
          });
          res.end();
          return;
        }
        logins++;
        await provider.interactionFinished(
          req,
          res,
          { login: { accountId } },
          { mergeWithLastSubmission: false },
        );
        return;
      }
      if (
        details.prompt.name === "consent" &&
        details.session?.accountId &&
        accounts()[details.session.accountId]?.enabled
      ) {
        const grant = details.grantId
          ? await provider.Grant.find(details.grantId)
          : new provider.Grant({
              accountId: details.session.accountId,
              clientId: details.params.client_id,
            });
        if (details.prompt.details.missingOIDCScope)
          grant.addOIDCScope(details.prompt.details.missingOIDCScope.join(" "));
        if (details.prompt.details.missingOIDCClaims)
          grant.addOIDCClaims(details.prompt.details.missingOIDCClaims);
        for (const [resource, missing] of Object.entries(
          details.prompt.details.missingResourceScopes ?? {},
        )) {
          if (resource !== config.origin) throw new Error("unexpected resource");
          grant.addResourceScope(resource, missing.join(" "));
        }
        await provider.interactionFinished(req, res, { consent: { grantId: await grant.save() } });
        return;
      }
      res.writeHead(403);
      res.end();
    })().catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  },
);
server.listen(Number(new URL(config.issuer).port), "127.0.0.1", () =>
  process.send?.({ ready: "oauth" }),
);
process.on("SIGTERM", () => server.close(() => process.exit(0)));
process.on("message", (message) => {
  if (message === "metrics") process.send?.({ nonceChallenges, logins });
});
