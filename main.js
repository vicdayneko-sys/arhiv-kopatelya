const { app, BrowserWindow, shell, ipcMain, protocol } = require('electron');
const { DatabaseSync } = require('node:sqlite');
protocol.registerSchemesAsPrivileged([{ scheme: 'mende', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
const path = require('path');
const fs = require('fs');
const https = require('https');
const { pipeline } = require('stream/promises');

const allowedHosts = new Set([
  'github.com', 'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'huggingface.co', 'hf.co'
]);

let mendeDb = null;
let mendeDbPath = '';
function getMendeDb() {
  const file = path.join(app.getPath('userData'), 'maps', 'mende-tver.sqlitedb');
  if (!fs.existsSync(file)) return null;
  if (!mendeDb || mendeDbPath !== file) {
    try { if (mendeDb) mendeDb.close(); } catch {}
    mendeDb = new DatabaseSync(file, { readOnly: true });
    mendeDbPath = file;
  }
  return mendeDb;
}

function safeFileName(name) {
  const clean = String(name || 'map.bin').replace(/[^A-Za-z0-9._-]/g, '_');
  return clean || 'map.bin';
}

function requestFile(urlText, outputPath, webContents, redirects = 0) {
  return new Promise((resolve, reject) => {
    let url;
    try { url = new URL(urlText); } catch { reject(new Error('Некорректная ссылка')); return; }
    if (url.protocol !== 'https:' || ![...allowedHosts].some(h => url.hostname === h || url.hostname.endsWith('.' + h))) {
      reject(new Error('Источник файла не входит в список разрешённых')); return;
    }
    if (redirects > 6) { reject(new Error('Слишком много перенаправлений')); return; }
    const request = https.get(url, response => {
      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        const location = response.headers.location;
        response.resume();
        if (!location) { reject(new Error('Пустое перенаправление')); return; }
        requestFile(new URL(location, url).toString(), outputPath, webContents, redirects + 1).then(resolve, reject);
        return;
      }
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error('Сервер вернул HTTP ' + response.statusCode));
        return;
      }
      const total = Number(response.headers['content-length']) || 0;
      let received = 0;
      response.on('data', chunk => {
        received += chunk.length;
        if (!webContents.isDestroyed()) webContents.send('maps:download-progress', {
          fileName: path.basename(outputPath), received, total,
          percent: total ? Math.min(100, received / total * 100) : 0
        });
      });
      const output = fs.createWriteStream(outputPath + '.part');
      pipeline(response, output).then(() => {
        fs.rmSync(outputPath, { force: true });
        fs.renameSync(outputPath + '.part', outputPath);
        if (!webContents.isDestroyed()) webContents.send('maps:download-progress', {
          fileName: path.basename(outputPath), received, total, percent: 100, complete: true
        });
        resolve({ fileName: path.basename(outputPath), bytes: received });
      }).catch(error => {
        try { fs.rmSync(outputPath + '.part', { force: true }); } catch {}
        reject(error);
      });
    });
    request.setTimeout(120000, () => request.destroy(new Error('Тайм-аут загрузки')));
    request.on('error', reject);
  });
}

ipcMain.handle('maps:start-download', async (event, payload) => {
  const fileName = safeFileName(payload && payload.fileName);
  const url = String(payload && payload.url || '');
  const folder = path.join(app.getPath('userData'), 'maps');
  fs.mkdirSync(folder, { recursive: true });
  const target = path.join(folder, fileName);
  const result = await requestFile(url, target, event.sender);
  return { ...result, path: target };
});

ipcMain.handle('mende:get-status', async () => {
  const file = path.join(app.getPath('userData'), 'maps', 'mende-tver.sqlitedb');
  if (!fs.existsSync(file)) return { installed: false, file, reason: 'Файл базы не найден' };
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const schema = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='tiles'").get();
    if (!schema) return { installed: true, valid: false, file, reason: 'В базе отсутствует таблица tiles' };
    const stats = db.prepare('SELECT COUNT(*) AS count, MIN(z) AS minZoom, MAX(z) AS maxZoom, MIN(x) AS minX, MAX(x) AS maxX, MIN(y) AS minY, MAX(y) AS maxY FROM tiles').get();
    const subdomains = db.prepare('SELECT DISTINCT s FROM tiles ORDER BY s LIMIT 16').all().map(row => row.s);
    return { installed: true, valid: true, file, ...stats, subdomains };
  } catch (error) {
    return { installed: true, valid: false, file, reason: String(error && error.message || error) };
  } finally {
    try { if (db) db.close(); } catch {}
  }
});

ipcMain.handle('maps:list-installed', async () => {
  const folder = path.join(app.getPath('userData'), 'maps');
  fs.mkdirSync(folder, { recursive: true });
  return fs.readdirSync(folder).filter(name => !name.endsWith('.part'));
});

function createWindow() {
  const win = new BrowserWindow({
    width: 1440, height: 920, minWidth: 980, minHeight: 680,
    show: false, autoHideMenuBar: true, backgroundColor: '#17251f',
    title: 'Архив Копателя',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) {
      event.preventDefault();
      if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    }
  });
  win.loadFile(path.join(__dirname, 'club', 'index.html'));
  win.once('ready-to-show', () => win.show());
}
app.whenReady().then(() => {
  protocol.handle('mende', async request => {
    try {
      const url = new URL(request.url);
      if (url.hostname !== 'tiles') return new Response('', { status: 404 });
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts.length !== 3) return new Response('', { status: 404 });
      const z = Number(parts[0]), x = Number(parts[1]), y = Number(parts[2].replace(/\.jpg$/i, ''));
      if (![z, x, y].every(Number.isInteger) || z < 9 || z > 13 || x < 0 || y < 0) return new Response('', { status: 404 });
      const db = getMendeDb();
      if (!db) {
        console.error('[Mende] SQLite file is missing:', path.join(app.getPath('userData'), 'maps', 'mende-tver.sqlitedb'));
        return new Response('Mende database is not installed', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      }
      // The downloaded SQLite package may contain more than one subdomain value.
      // Select an available tile for this XYZ coordinate instead of assuming s=0.
      const row = db.prepare('SELECT image FROM tiles WHERE x=? AND y=? AND z=? ORDER BY s LIMIT 1').get(x, y, 17 - z);
      if (!row || !row.image) return new Response('Mende tile not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      const image = Buffer.from(row.image);
      if (image.length < 4 || image[0] !== 0xff || image[1] !== 0xd8) {
        console.error('[Mende] Tile is not a JPEG:', { z, x, y, bytes: image.length });
        return new Response('Mende tile data is invalid', { status: 500, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      }
      return new Response(image, { status: 200, headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=86400' } });
    } catch (error) {
      console.error('[Mende] Tile handler failed:', error);
      return new Response('Mende tile handler failed: ' + String(error && error.message || error), { status: 500, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
  });

  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });