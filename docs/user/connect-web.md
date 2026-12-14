# Kode Connect Web

Connect Web is a phone-friendly remote client. Open your Connect service’s website and sign in. Its bundled client already knows the service address. When using a separately hosted website, add a trusted Connect service and confirm its identity first. Select your computer. If the browser shows a verification code, approve it in Kode on that computer after checking that the codes match. You can then open projects and conversations, send messages and images, answer approvals and questions, stop tasks, and read results and files.

Each visitor signs in to their own Connect account. The website does not run agents or store a shared account for visitors. Tasks continue on the selected computer when the browser is closed. Your phone still needs network access, including a VPN when the service is private.

### Connecting from home

Before leaving, open the Kode Connect host binding on the computer you want to reach. Under **New device access**, choose a policy and confirm it. Each computer has its own policy.

- **Host approval** is the default. Approve each new browser or phone on the host once.
- **Trusted devices** lets an approved phone or browser approve a new device. Connect to the same host from the approved device and check the code before approving.
- **Trust account** lets any device signed in to the displayed account connect directly. Choose this only if you trust your Connect service to verify the account. Switching away from account trust disconnects all devices on this binding and requires them to be approved again.

If the options are missing, update the host and client. Remote approval also requires a compatible relay. An administrator can lock the policy.

Tabs in one browser profile share sign-in, device keys and conversation caches. Signing out clears login credentials but keeps the device key for your next sign-in. On a shared computer, remove the service to forget the key. A different browser profile or website origin has its own key.

If you lose a device, revoke it on the host. If the account itself may be compromised, switch back to host approval first. Someone with the account could otherwise sign in with a new device key.

Connect Web follows the Mobile App's theme and switches between light and dark with the system. It supports English and Chinese using the browser's language. Add the website to your home screen for a standalone window. It needs an online connection; it does not provide offline execution.

Requests that need a desktop-only action, such as entering a secret or linking another environment, show a prompt to continue in Kode on your computer. File viewing is read only. When sending loses its connection before confirmation, check the conversation after reconnecting before sending again: the task may already have started.

## Hosting

From a Kode checkout with dependencies installed:

```sh
cd apps/connect-web
vp run build
```

The recommended deployment is the complete `kode-connect-server` installer. It includes this client, serves `/` and `/connect-callback`, supplies its own address in `/config.json`, and registers same-origin browser login automatically. The original setup page remains at `/onboarding`. Updates preserve service identity and host bindings.

For a separately hosted static website, serve the contents of `apps/connect-web/dist` at the root of an HTTPS website. This is a static application; it needs no application backend of its own. Route unknown page paths, including `/connect-callback`, to `index.html`. Serve existing assets normally. Use revalidation for HTML, the manifest and `config.json`; hashed files in `assets/` can be cached long term. Keep the site's code and deployment under your control: it holds visitors' browser credentials.

To prefill the service address when a visitor adds a service, edit the deployed `config.json`:

```json
{ "defaultService": "https://connect.example.com" }
```

This is public configuration. When the configured service is the same HTTPS origin as the website, visitors can sign in directly. For a different service origin, visitors confirm the service identity before sign-in. They can still add other compatible services. No service address is compiled into the application.

Each Connect service must implement [Kode Connect V1](../connect/experimental-v1.md), publish a Web OAuth client, and register the website's exact origin and `/connect-callback` redirect. For `kode-connect-server`, add the website origin to `webOrigins`, for example `https://remote.example.com`, and restart that service. The service must allow the required browser CORS and DPoP headers. Use trusted HTTPS/WSS certificates for every endpoint the browser accesses. A successful login alone does not prove the Host's Kode protocol is compatible.

For the bundled deployment, a reverse proxy forwards all paths to Connect; no separate static root or SPA fallback is needed. Preserve OAuth response headers, especially the consent page’s `Referrer-Policy: same-origin`. Appending `no-referrer` causes browsers to submit an opaque origin and fail sign-in. Run `kode-connect doctor` through the public HTTPS address before publishing updates.

For local development, run `vp run dev` in `apps/connect-web` (port 5744), and register `http://127.0.0.1:5744` with an isolated test service. Do not set `VITE_HTTP_URL` or `VITE_WS_URL`. Host browser-origin settings must also allow this development origin; production sites need HTTPS origins.
