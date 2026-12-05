export default {
  async fetch(request, env) {
    const incomingUrl = new URL(request.url);

    if (incomingUrl.pathname === "/api" || incomingUrl.pathname.startsWith("/api/")) {
      if (!env.API_ORIGIN) {
        return Response.json(
          { detail: "The API_ORIGIN Worker variable is not configured." },
          { status: 503 },
        );
      }

      let upstreamUrl;
      try {
        const apiOrigin = new URL(env.API_ORIGIN);

        if (apiOrigin.protocol !== "https:" && apiOrigin.protocol !== "http:") {
          throw new Error("Invalid protocol");
        }

        upstreamUrl = new URL(
          incomingUrl.pathname + incomingUrl.search,
          apiOrigin.origin,
        );
      } catch {
        return Response.json(
          { detail: "The API_ORIGIN Worker variable is invalid." },
          { status: 500 },
        );
      }

      const headers = new Headers(request.headers);
      headers.delete("host");

      const init = {
        method: request.method,
        headers,
        redirect: "manual",
      };

      if (request.method !== "GET" && request.method !== "HEAD") {
        init.body = request.body;
      }

      return fetch(new Request(upstreamUrl.toString(), init));
    }

    return env.ASSETS.fetch(request);
  },
};
