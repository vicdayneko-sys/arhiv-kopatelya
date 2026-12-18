import Database from "better-sqlite3";
import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
import { createReadStream } from "node:fs";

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
const client = new S3Client({
  region: "auto",
  endpoint: `https://${process.env.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY
  }
});
const db = new Database(dbPath, { readonly: true, fileMustExist: true });
const rows = db.prepare("SELECT x, y, z, image FROM tiles ORDER BY z, x, y").iterate();
const concurrency = 12;
let active = [];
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
  if (completed % 500 === 0) console.log(`Uploaded ${completed} tiles…`);
}

try {
  for (const row of rows) {
    const task = upload(row).catch(error => {
      failed++;
      console.error(`Failed tile z=${row.z} x=${row.x} y=${row.y}:`, error.message);
    });
    active.push(task);
    if (active.length >= concurrency) {
      await Promise.race(active);
      active = active.filter(p => p !== task);
    }
  }
  await Promise.all(active);
} finally {
  db.close();
}
console.log(`Finished. Uploaded: ${completed}; failed: ${failed}.`);
if (failed) process.exitCode = 1;
