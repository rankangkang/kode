import { createRouter, RouterHistory } from "@tanstack/react-router";

import { isConnectServerBuild, legacyConnectLocation } from "./cloud/connectServer";
import { observeNavigationBlockers } from "./lib/navigationBlockers";
import { routeTree } from "./routeTree.gen";

export function getRouter(history: RouterHistory) {
  return createRouter({
    routeTree,
    // Keep "/" as the internal workspace index so existing in-app navigation lands at /app.
    ...(isConnectServerBuild
      ? {
          rewrite: {
            input: ({ url }) => {
              const home =
                url.pathname === "/" &&
                url.hash !== "#install" &&
                !legacyConnectLocation(url.hash.slice(1));
              if (home || /^\/download\/?$/.test(url.pathname)) {
                url.pathname = "/connect-services";
                url.searchParams.set("connectPage", home ? "home" : "download");
              } else if (/^\/app\/?$/.test(url.pathname)) url.pathname = "/";
              return url;
            },
            output: ({ url }) => {
              const page = url.searchParams.get("connectPage");
              if (url.pathname === "/") url.pathname = "/app";
              else if (
                url.pathname === "/connect-services" &&
                (page === "home" || page === "download")
              ) {
                url.pathname = page === "home" ? "/" : "/download";
                url.searchParams.delete("connectPage");
              }
              return url;
            },
          },
        }
      : {}),
    history: observeNavigationBlockers(history),
    context: {},
    defaultPreload: "intent",
  });
}

export type AppRouter = ReturnType<typeof getRouter>;

declare module "@tanstack/react-router" {
  interface Register {
    router: AppRouter;
  }
}
