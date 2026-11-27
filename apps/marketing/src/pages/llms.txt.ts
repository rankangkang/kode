import type { APIRoute } from "astro";

export const GET: APIRoute = () =>
  new Response(
    "# Kode\n\nKode is an unofficial fork of T3 Code. Not affiliated with, endorsed by, or maintained by T3 Tools, Inc.\n\nSource: https://github.com/rankangkang/kode\nUpstream: https://github.com/pingdotgg/t3code\n",
    { headers: { "Content-Type": "text/plain; charset=utf-8" } },
  );
