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

// Локальный ИИ: Ollama доступен только на этом компьютере (127.0.0.1).
ipcMain.handle('ai:local-status', async () => {
  try {
    const response = await fetch('http://127.0.0.1:11434/api/tags', { signal: AbortSignal.timeout(4000) });
    if (!response.ok) return { available: false, reason: 'Ollama вернул HTTP ' + response.status };
    const data = await response.json();
    const models = Array.isArray(data.models) ? data.models.map(m => m.name) : [];
    return { available: true, modelInstalled: models.some(n => /^qwen2\.5vl:3b(?:$|\s)/i.test(n)), models };
  } catch (error) {
    return { available: false, reason: 'Ollama не запущен или не установлен. ' + String(error && error.message || error) };
  }
});

ipcMain.handle('ai:analyze-satellite', async (_event, payload) => {
  const image = String(payload && payload.image || '');
  const category = payload && payload.category === 'churches' ? 'churches' : 'settlements';
  if (!image || image.length > 12_000_000 || !/^[A-Za-z0-9+/=]+$/.test(image)) {
    throw new Error('Снимок карты пустой или слишком большой.');
  }
  const context = String(payload && payload.context || '').slice(0, 500);
  const prompt = [
    'Ты выполняешь осторожный визуальный анализ спутникового снимка для картографического исследования. Не делай вывод о наличии или отсутствии исторического объекта только по одному современному снимку.',
    'Категория: ' + (category === 'churches' ? 'возможная церковь, часовня или связанная с ними территория' : 'возможная территория бывшего поселения или отдельные следы старой застройки'),
    context ? 'Контекст от исследователя: ' + context : 'Исторический контекст не предоставлен.',
    'Внимательно рассмотри весь кадр. Для поселений оценивай группы прямоугольных/линейных следов, необычные границы полей, остатки уличной структуры, дорожные подходы, изменения растительности и рельефа. Для церквей оценивай план и положение отдельного здания, прилегающую территорию и возможный исторический двор, но не определяй религиозное назначение только по форме крыши.',
    'Разделяй наблюдение и догадку. Не называй современные постройки историческими. Не выдумывай детали, которых не видно. Если снимок слишком мелкий, закрыт лесом, тенями, облаками или современной застройкой, прямо укажи это в evidence и снизь confidence.',
    'Если есть слабые, но заслуживающие проверки признаки, верни их как кандидаты с confidence 0.15–0.49. Средние признаки: 0.50–0.69. Хорошо различимые визуальные признаки: 0.70–0.85. Не используй значения выше 0.85.',
    'Пустой detections возвращай только если на снимке действительно нет даже слабых кандидатов или изображение невозможно оценить. Не считай отсутствие очевидных зданий доказательством отсутствия бывшего поселения.',
    'Координаты bbox укажи в нормализованной шкале 0..1000: [x_min,y_min,x_max,y_max], начало координат в левом верхнем углу. Ограничивай рамку только областью видимого признака, а не всем кадром.',
    'Максимум 8 кандидатов. confidence от 0 до 1. evidence кратко описывает конкретный видимый признак и ограничения снимка.',
    'Верни только JSON без Markdown строго такого вида: {"detections":[{"label":"settlement или church","bbox":[100,100,300,300],"confidence":0.35,"evidence":"слабые линейные следы и прямоугольная структура; требуется проверка"}]}'
  ].join(' ');
  const response = await fetch('http://127.0.0.1:11434/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(180000),
    body: JSON.stringify({
      model: 'qwen2.5vl:3b',
      stream: false,
      format: 'json',
      messages: [{ role: 'user', content: prompt, images: [image] }],
      options: { temperature: 0.2, num_predict: 900, num_ctx: 8192 }
    })
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error('Ошибка локальной модели HTTP ' + response.status + (detail ? ': ' + detail.slice(0, 300) : ''));
  }
  const data = await response.json();
  let parsed;
  try { parsed = JSON.parse(data.message && data.message.content || '{}'); }
  catch { throw new Error('Модель вернула ответ не в формате JSON. Повтори анализ.'); }
  const detections = Array.isArray(parsed.detections) ? parsed.detections.slice(0, 8).map(item => {
    const b = Array.isArray(item.bbox) ? item.bbox.map(v => Math.max(0, Math.min(1000, Number(v) || 0))) : [];
    if (b.length !== 4 || b[2] <= b[0] || b[3] <= b[1]) return null;
    return {
      label: category === 'churches' ? 'church' : 'settlement',
      bbox: b,
      confidence: Math.max(0, Math.min(1, Number(item.confidence) || 0)),
      evidence: String(item.evidence || '').slice(0, 400)
    };
  }).filter(Boolean) : [];
  return { detections, model: 'qwen2.5vl:3b' };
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