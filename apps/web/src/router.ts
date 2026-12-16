import { createRouter, RouterHistory } from "@tanstack/react-router";

import { isConnectServerBuild } from "./cloud/connectServer";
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
              if (url.pathname === "/app" || url.pathname === "/app/") url.pathname = "/";
              return url;
            },
            output: ({ url }) => {
              if (url.pathname === "/") url.pathname = "/app";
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
