const ALLOWED_ORIGINS = new Set([
  "https://vicdayneko-sys.github.io"
]);

function corsHeaders(origin) {
  const allowed = ALLOWED_ORIGINS.has(origin) ? origin : "https://vicdayneko-sys.github.io";
  return {
    "Access-Control-Allow-Origin": allowed,
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";
    const cors = corsHeaders(origin);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", { status: 405, headers: cors });
    }

    const match = url.pathname.match(/^\/tiles\/(9|10|11|12|13)\/(\d+)\/(\d+)\.jpg$/);
    if (!match) return new Response("Not found", { status: 404, headers: cors });

    const [, zoom, x, y] = match;
    const key = `${zoom}/${x}/${y}.jpg`;
    const object = await env.MENDE_TILES.get(key, request.method === "HEAD" ? { onlyIf: request.headers } : {});
    if (!object) return new Response("Tile not found", { status: 404, headers: cors });

    const headers = new Headers(cors);
    object.writeHttpMetadata(headers);
    headers.set("Content-Type", "image/jpeg");
    headers.set("Cache-Control", "public, max-age=31536000, immutable");
    headers.set("ETag", object.httpEtag);
    return new Response(request.method === "HEAD" ? null : object.body, { headers });
  }
};
