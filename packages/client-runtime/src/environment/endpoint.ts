export * from "@t3tools/shared/advertisedEndpoint";

export const environmentEndpointUrl = (httpBaseUrl: string, pathname: string): string => {
  const url = new URL(httpBaseUrl);
  const basePath = url.pathname === "/" ? "" : url.pathname.replace(/\/+$/u, "");
  const suffix = pathname.startsWith("/") ? pathname : `/${pathname}`;
  url.pathname = `${basePath}${suffix}`;
  url.search = "";
  url.hash = "";
  return url.toString();
};
