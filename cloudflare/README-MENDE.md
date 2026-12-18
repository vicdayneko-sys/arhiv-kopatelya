# Hosting the Mende 1853 tiles

The SQLite file is not placed in the GitHub repository. The 27,417 JPEG tiles are stored in Cloudflare R2 and served by the Worker in this folder. Original raster inscriptions and watermarks are preserved.

## One-time setup

1. In Cloudflare, create an R2 bucket named `mende-tiles`.
2. Create an R2 API token with Object Read & Write permissions for that bucket.
3. In this folder, install Worker tooling: `npm install -g wrangler`.
4. Run `wrangler login`, then from `cloudflare/` run `wrangler deploy`.
5. On a computer with Node.js 20+, go to `cloudflare/import/` and run `npm install`.
6. Set environment variables `CLOUDFLARE_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, and `R2_SECRET_ACCESS_KEY`. Optional: `R2_BUCKET=mende-tiles`.
7. Run `npm run import -- /path/to/mende-tver.sqlitedb`. The importer maps the database's stored zoom values to web zooms with `webZoom = 17 - storedZoom`.

The worker serves tiles at `/tiles/{z}/{x}/{y}.jpg` for web zooms 9–13. Configure the site's `TVER_MENDE_TILE_URL` to the deployed Worker URL plus `/tiles/{z}/{x}/{y}.jpg`.

## Attribution

Keep the raster tiles unchanged, including all embedded inscriptions and watermarks. Display an active source link to [Это Место](https://etomesto.com/map-tver_mende/?x=35.314&y=57.262) next to the map and in the site's data sources. Confirm the provider's current terms before enabling paid access.
