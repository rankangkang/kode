# Kode Connect Web

Connect Web is a phone-friendly remote client. Open the website, add a trusted Connect service, confirm its identity, and sign in. Select your computer and approve the new browser in Kode on that computer. You can then open projects and conversations, send messages and images, answer approvals and questions, stop tasks, and read results and files.

Each visitor signs in to their own Connect account. The website does not run agents or store a shared account for visitors. Tasks continue on the selected computer when the browser is closed. Your phone still needs network access, including a VPN when the service is private.

The browser remembers trusted services, device keys, login credentials and conversation caches in its website storage. Tabs in one browser profile share this state. Sign out on a shared device; use separate browser profiles for separate users. Removing a service also removes its saved connection. Browser storage belongs to the website origin, so another deployment has its own device approval.

Connect Web follows the Mobile App's theme and switches between light and dark with the system. It supports English and Chinese using the browser's language. Add the website to your home screen for a standalone window. It needs an online connection; it does not provide offline execution.

Requests that need a desktop-only action, such as entering a secret or linking another environment, show a prompt to continue in Kode on your computer. File viewing is read only. When sending loses its connection before confirmation, check the conversation after reconnecting before sending again: the task may already have started.

## Hosting

From a Kode checkout with dependencies installed:

```sh
cd apps/connect-web
vp run build
```

Serve the contents of `apps/connect-web/dist` at the root of an HTTPS website. This is a static application; it needs no application backend of its own. Route unknown page paths, including `/connect-callback`, to `index.html`. Serve existing assets normally. Use revalidation for HTML, the manifest and `config.json`; hashed files in `assets/` can be cached long term. Keep the site's code and deployment under your control: it holds visitors' browser credentials.

To prefill the service address when a visitor adds a service, edit the deployed `config.json`:

```json
{ "defaultService": "https://connect.example.com" }
```

This is public configuration. The visitor still confirms the service identity and authorizes sign-in, and can add other compatible services. No service address is compiled into the application.

Each Connect service must implement [Kode Connect V1](../connect/experimental-v1.md), publish a Web OAuth client, and register the website's exact origin and `/connect-callback` redirect. For `kode-connect-server`, add the website origin to `webOrigins`, for example `https://remote.example.com`, and restart that service. The service must allow the required browser CORS and DPoP headers. Use trusted HTTPS/WSS certificates for every endpoint the browser accesses. A successful login alone does not prove the Host's Kode protocol is compatible.

You may host the static files on the Connect service's domain through a reverse proxy. Preserve the service's existing OAuth, discovery and API routes; send only client page routes to the SPA fallback. The Connect server installer does not yet build or install this frontend automatically.

For local development, run `vp run dev` in `apps/connect-web` (port 5744), and register `http://127.0.0.1:5744` with an isolated test service. Do not set `VITE_HTTP_URL` or `VITE_WS_URL`. Host browser-origin settings must also allow this development origin; production sites need HTTPS origins.
