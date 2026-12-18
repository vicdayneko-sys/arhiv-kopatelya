import Database from "better-sqlite3";
import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";

const dbPath = process.argv[2];
if (!dbPath) {
  console.error("Usage: npm run import -- /path/to/mende-tver.sqlitedb");
  process.exit(1);
}

const required = ["CLOUDFLARE_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"];
for (const name of required) {
  if (!process.env[name]) throw new Error(`Missing environment variable: ${name}`);
}

const bucket = process.env.R2_BUCKET || "mende-tiles";
const expectedTiles = Number(process.env.EXPECTED_TILES || 27417);
const client = new S3Client({
  region: "auto",
  endpoint: `https://${process.env.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY
  },
  maxAttempts: 5
});

const db = new Database(dbPath, { readonly: true, fileMustExist: true });
const count = db.prepare("SELECT COUNT(*) AS n FROM tiles").get().n;
const bad = db.prepare("SELECT COUNT(*) AS n FROM tiles WHERE image IS NULL OR length(image)=0").get().n;
const zooms = db.prepare("SELECT DISTINCT z FROM tiles ORDER BY z").all().map(row => Number(row.z));
if (count !== expectedTiles) {
  db.close();
  throw new Error(`Unexpected tile count: expected ${expectedTiles}, found ${count}`);
}
if (bad) {
  db.close();
  throw new Error(`Database contains ${bad} empty tile images`);
}
if (zooms.some(z => z < 4 || z > 8)) {
  db.close();
  throw new Error(`Unexpected SQLite zoom levels: ${zooms.join(", ")}`);
}

const rows = db.prepare("SELECT x, y, z, image FROM tiles ORDER BY z, x, y").iterate();
const concurrency = 10;
const active = new Set();
let completed = 0;
let failed = 0;

async function upload(row) {
  const webZoom = 17 - Number(row.z);
  const key = `${webZoom}/${row.x}/${row.y}.jpg`;
  await client.send(new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    Body: row.image,
    ContentType: "image/jpeg",
    CacheControl: "public, max-age=31536000, immutable"
  }));
  completed++;
  if (completed % 250 === 0 || completed === count) {
    console.log(`Uploaded ${completed}/${count} tiles (${Math.round(completed / count * 100)}%)`);
  }
}

try {
  for (const row of rows) {
    let task;
    task = upload(row).catch(error => {
      failed++;
      console.error(`Failed tile z=${row.z} x=${row.x} y=${row.y}:`, error.message);
    }).finally(() => active.delete(task));
    active.add(task);
    if (active.size >= concurrency) await Promise.race(active);
  }
  await Promise.all(active);
} finally {
  db.close();
}

console.log(`Finished. Expected: ${count}; uploaded: ${completed}; failed: ${failed}.`);
if (failed || completed !== count) process.exitCode = 1;
