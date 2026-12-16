# Kode Connect Web

The service homepage (`/`) stays open even when you’re signed in. Bookmark `/app` to resume your workspace directly. Use `/download` for desktop installers, `/docs` for setup instructions, and `/deploy` for self-hosting. You can also open the homepage, guide, and downloads from connection settings.

To get started, choose **Open Web App** on the homepage, then **Sign in**. The bundled Kode Web client already knows the service address. When using a separately hosted website, add a trusted Connect service and confirm its identity first. Select **Use this connection** for your computer. If the browser shows a verification code, approve it in Kode on that computer after checking that the codes match. Once connected, select **Continue to workspace**. You can then open projects and conversations, send messages and attachments, answer requests, stop tasks and inspect changes.

Each visitor signs in to their own Connect account. The website does not run agents or store a shared account for visitors. Tasks continue on the selected computer when the browser is closed. Your phone still needs network access, including a VPN when the service is private.

### Connecting from home

Before leaving, open the Kode Connect host binding on the computer you want to reach. Under **New device access**, choose a policy and confirm it. Each computer has its own policy.

- **Host approval** is the default. Approve each new browser or phone on the host once.
- **Trusted devices** lets an approved phone or browser approve a new device. Connect to the same host from the approved device and check the code before approving.
- **Trust account** lets any device signed in to the displayed account connect directly. Choose this only if you trust your Connect service to verify the account. Switching away from account trust disconnects all devices on this binding and requires them to be approved again.

If the options are missing, update the host and client. Remote approval also requires a compatible relay. An administrator can lock the policy.

Tabs in one browser profile share sign-in, device keys and conversation caches. Signing out clears login credentials but keeps the device key for your next sign-in. On a shared computer, remove the service to forget the key. A different browser profile or website origin has its own key.

If you lose a device, revoke it on the host. If the account itself may be compromised, switch back to host approval first. Someone with the account could otherwise sign in with a new device key.

### Working from a browser

The bundled website uses the same workspace as Kode Web. Open a project to start a thread or continue an existing one. Use **Add pairing link** to pair directly with another computer. Only add services and computers you trust to a website you trust. The site supplies the code that uses your browser’s credentials.

### Upgrading from the older phone client

Use the same browser profile and HTTPS address to keep your saved services and device approval. An existing conversation link opens once its original service and computer reconnect. If you signed out, sign in again and select the computer.

Keep the original tab open and reload it after the upgrade. Open the same conversation to review any unsent text saved in that tab. Choose **Restore prompt** to put it in an empty message box, or **Copy** if you already have a new draft. Choose **Dismiss** to stop seeing the reminder for that draft in this tab. Nothing is sent automatically. Reattach files and check the model and permission mode before sending. The old client kept attachments only in memory, so save them before reloading.

## Hosting

The recommended deployment is the complete `kode-connect-server` installer. The server renders the homepage and downloads directly, serves this client at `/app` and `/connect-callback`, supplies its own address in `/config.json`, and registers same-origin browser login automatically. The original setup page remains at `/onboarding`. Installed web apps start at `/app`. Updates preserve service identity and host bindings.

For a separately hosted static website, run `vp run build:connect` in `apps/web` after installing the workspace dependencies. Serve the contents of `apps/web/dist-connect` at the root of an HTTPS website. The static site connects to remote hosts and needs no local Kode server. Route unknown page paths, including `/app`, `/connect-services` and `/connect-callback`, to `index.html`. Serve existing assets normally. The standalone build only provides the workspace. Set the manifest’s `start_url` to `/app` and provide your own homepage, `/download`, `/docs` and `/deploy` routes. Use revalidation for HTML, the manifest and `config.json`; hashed files in `assets/` can be cached long term. Keep the site's code and deployment under your control: it holds visitors' browser credentials.

To prefill the service address, create `config.json` at the root of the deployed site.

```json
{ "defaultService": "https://connect.example.com" }
```

This is public configuration. When the configured service is the same HTTPS origin as the website, visitors can sign in directly. For a different service origin, visitors confirm the service identity before sign-in. They can still add other compatible services. No service address is compiled into the application.

Each Connect service must implement [Kode Connect V1](../connect/experimental-v1.md), publish a Web OAuth client, and register the website's exact origin and `/connect-callback` redirect. For `kode-connect-server`, add the website origin to `webOrigins`, for example `https://remote.example.com`, and restart that service. The service must allow the required browser CORS and DPoP headers. Use trusted HTTPS/WSS certificates for every endpoint the browser accesses. A successful login alone does not prove the Host's Kode protocol is compatible.

For the bundled deployment, a reverse proxy forwards all paths to Connect; no separate static root or SPA fallback is needed. Preserve OAuth response headers, especially the consent page’s `Referrer-Policy: same-origin`. Appending `no-referrer` causes browsers to submit an opaque origin and fail sign-in. Run `kode-connect doctor` through the public HTTPS address before publishing updates.
