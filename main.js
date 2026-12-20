// Desktop build 2.5.4: offline SQLite map import and tile protocol support.
const { app, BrowserWindow, shell, ipcMain, protocol, dialog, net } = require('electron');
const { DatabaseSync } = require('node:sqlite');
protocol.registerSchemesAsPrivileged([
  { scheme: 'mende', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
  { scheme: 'mendeyar', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
  { scheme: 'don1865', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }
]);
const path = require('path');
const fs = require('fs');
const { pipeline } = require('stream/promises');
const { isAllowedDownloadUrl, resolveAllowedRedirect } = require('./download-policy');

const allowedHosts = new Set([
  'github.com', 'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'huggingface.co', 'hf.co'
]);

let mendeDb = null;
let mendeDbPath = '';
let don1865Db = null;
let don1865DbPath = '';
let yaroslavlMendeDb = null;
let yaroslavlMendeDbPath = '';
function getDon1865Db() {
  const file = path.join(app.getPath('userData'), 'maps', 'voysko-donskoe-1865.sqlitedb');
  if (!fs.existsSync(file)) return null;
  if (!don1865Db || don1865DbPath !== file) {
    try { if (don1865Db) don1865Db.close(); } catch {}
    don1865Db = new DatabaseSync(file, { readOnly: true });
    don1865DbPath = file;
  }
  return don1865Db;
}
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

function getYaroslavlMendeDb() {
  const file = path.join(app.getPath('userData'), 'maps', 'mende-yaroslavl.sqlitedb');
  if (!fs.existsSync(file)) return null;
  if (!yaroslavlMendeDb || yaroslavlMendeDbPath !== file) {
    try { if (yaroslavlMendeDb) yaroslavlMendeDb.close(); } catch {}
    yaroslavlMendeDb = new DatabaseSync(file, { readOnly: true });
    yaroslavlMendeDbPath = file;
  }
  return yaroslavlMendeDb;
}

function safeFileName(name) {
  const clean = String(name || 'map.bin').replace(/[^A-Za-z0-9._-]/g, '_');
  return clean || 'map.bin';
}

function validateDownloadedMap(filePath) {
  let db;
  try {
    db = new DatabaseSync(filePath, { readOnly: true });
    const integrity = db.prepare('PRAGMA quick_check').get();
    if (integrity?.quick_check !== 'ok') throw new Error('SQLite quick_check не пройден.');
    const schema = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='tiles'").get();
    if (!schema) throw new Error('В SQLite-файле отсутствует таблица tiles.');
    const stats = db.prepare('SELECT COUNT(*) AS count, MIN(z) AS minZoom, MAX(z) AS maxZoom FROM tiles').get();
    if (!Number(stats.count)) throw new Error('В базе нет тайлов.');
    const columns = db.prepare('PRAGMA table_info(tiles)').all().map(row => row.name);
    if (!columns.includes('image')) throw new Error('В таблице tiles отсутствует поле image.');
    const sample = db.prepare('SELECT image FROM tiles WHERE image IS NOT NULL LIMIT 1').get();
    const image = sample?.image ? Buffer.from(sample.image) : Buffer.alloc(0);
    if (image.length < 4 || image[0] !== 0xff || image[1] !== 0xd8) throw new Error('Образец тайла не является JPEG.');
    return { valid: true, integrity: integrity.quick_check, count: Number(stats.count), minZoom: stats.minZoom, maxZoom: stats.maxZoom, bytes: fs.statSync(filePath).size };
  } finally { try { if (db) db.close(); } catch {} }
}

function requestFile(urlText, outputPath, webContents, redirects = 0) {
  return new Promise((resolve, reject) => {
    let url;
    try { url = new URL(urlText); } catch { reject(new Error('Некорректная ссылка')); return; }
    if (!isAllowedDownloadUrl(url.toString())) {
      reject(new Error('Источник файла не входит в список разрешённых')); return;
    }
    if (redirects > 6) { reject(new Error('Слишком много перенаправлений')); return; }
    const partPath = outputPath + '.part';
    const offset = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0;
    // Electron net.request использует системное хранилище доверенных сертификатов ОС.
    // Проверка TLS остаётся включённой; исправляется только несовпадение CA-хранилищ Node.js и Windows.
    const request = net.request({
      url: url.toString(),
      method: 'GET',
      headers: offset ? { Range: 'bytes=' + offset + '-' } : {},
    });
    let redirectCount = redirects;
    request.on('redirect', (statusCode, method, redirectUrl) => {
      let nextUrl;
      try { nextUrl = resolveAllowedRedirect(redirectUrl, url); } catch {
        request.abort(); reject(new Error('Сервер вернул некорректный адрес перенаправления.')); return;
      }
      const allowed = isAllowedDownloadUrl(nextUrl.toString());
      if (!allowed) {
        request.abort(); reject(new Error('Перенаправление на неразрешённый HTTPS-хост запрещено: ' + nextUrl.hostname)); return;
      }
      if (++redirectCount > 6) {
        request.abort(); reject(new Error('Слишком много перенаправлений')); return;
      }
      request.followRedirect();
    });
    request.on('response', response => {
      const rawRange = response.headers['content-range'];
      const contentRange = Array.isArray(rawRange) ? rawRange[0] : rawRange;
      const rawLength = response.headers['content-length'];
      const contentLength = Array.isArray(rawLength) ? rawLength[0] : rawLength;
      let append = false, initialBytes = 0, total = 0;
      if (response.statusCode === 206) {
        const range = String(contentRange || '').match(/^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i);
        if (!range || Number(range[1]) !== offset || !offset) { response.resume(); reject(new Error('Некорректный диапазон продолжения загрузки.')); return; }
        append = true; initialBytes = offset; total = range[3] === '*' ? 0 : Number(range[3]);
      } else if (response.statusCode === 200) {
        initialBytes = 0; total = Number(contentLength) || 0;
      } else { response.resume(); reject(new Error('Сервер вернул HTTP ' + response.statusCode)); return; }
      let received = initialBytes;
      response.on('data', chunk => {
        received += chunk.length;
        if (!webContents.isDestroyed()) webContents.send('maps:download-progress', {
          fileName: path.basename(outputPath), received, total,
          percent: total ? Math.min(100, received / total * 100) : 0, resumed: append
        });
      });
      const output = fs.createWriteStream(partPath, { flags: append ? 'a' : 'w' });
      pipeline(response, output).then(() => {
        const actualBytes = fs.statSync(partPath).size;
        if (total && actualBytes !== total) throw new Error('Загрузка не завершена: ' + actualBytes + ' из ' + total + ' байт. Повтори для продолжения.');
        const validation = validateDownloadedMap(partPath);
        fs.rmSync(outputPath, { force: true }); fs.renameSync(partPath, outputPath);
        if (!webContents.isDestroyed()) webContents.send('maps:download-progress', {
          fileName: path.basename(outputPath), received: actualBytes, total: total || actualBytes,
          percent: 100, complete: true, validated: true
        });
        resolve({ fileName: path.basename(outputPath), bytes: actualBytes, resumed: append, validation });
      }).catch(error => reject(new Error('Файл не установлен. ' + String(error.message || error) + ' Частичная загрузка сохранена.')));
    });
    request.on('error', reject);
    request.end();
  });
}

ipcMain.handle('maps:start-download', async (event, payload) => {
  const fileName = safeFileName(payload && payload.fileName);
  if (!['mende-tver.sqlitedb', 'voysko-donskoe-1865.sqlitedb', 'mende-yaroslavl.sqlitedb'].includes(fileName)) throw new Error('Разрешена загрузка только поддерживаемых SQLite-карт.');
  const url = String(payload && payload.url || '');
  const folder = path.join(app.getPath('userData'), 'maps');
  fs.mkdirSync(folder, { recursive: true });
  const target = path.join(folder, fileName);
  const result = await requestFile(url, target, event.sender);
  return { ...result, path: target };
});

ipcMain.handle('maps:import-don1865', async () => {
  const result = await dialog.showOpenDialog({
    title: 'Выбери базу карты Войска Донского',
    properties: ['openFile'],
    filters: [{ name: 'SQLite database', extensions: ['sqlitedb', 'sqlite', 'db'] }]
  });
  if (result.canceled || !result.filePaths[0]) return { canceled: true };
  const source = result.filePaths[0];
  let check;
  try {
    check = new DatabaseSync(source, { readOnly: true });
    const hasTiles = check.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='tiles'").get();
    if (!hasTiles) throw new Error('В выбранном файле нет таблицы tiles.');
    const stats = check.prepare('SELECT COUNT(*) AS count, MIN(z) AS minZoom, MAX(z) AS maxZoom FROM tiles').get();
    if (!stats.count) throw new Error('В базе нет растровых тайлов.');
    const sample = check.prepare('SELECT image FROM tiles LIMIT 1').get();
    const bytes = sample && sample.image ? Buffer.from(sample.image) : Buffer.alloc(0);
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error('Тайлы не распознаны как JPEG.');
    check.close(); check = null;
    const folder = path.join(app.getPath('userData'), 'maps');
    fs.mkdirSync(folder, { recursive: true });
    const target = path.join(folder, 'voysko-donskoe-1865.sqlitedb');
    try { if (don1865Db) don1865Db.close(); } catch {}
    don1865Db = null; don1865DbPath = '';
    fs.copyFileSync(source, target);
    return { installed: true, fileName: path.basename(target), bytes: fs.statSync(target).size, ...stats };
  } finally { try { if (check) check.close(); } catch {} }
});

ipcMain.handle('maps:import-yaroslavl-mende', async () => {
  const result = await dialog.showOpenDialog({
    title: 'Выбери SQLite-базу карты Менде — Ярославская губерния',
    properties: ['openFile'],
    filters: [{ name: 'SQLite database', extensions: ['sqlitedb', 'sqlite', 'db'] }]
  });
  if (result.canceled || !result.filePaths[0]) return { canceled: true };
  const source = result.filePaths[0];
  let check;
  try {
    check = new DatabaseSync(source, { readOnly: true });
    if (!check.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='tiles'").get()) throw new Error('В выбранном файле отсутствует таблица tiles.');
    const columns = check.prepare('PRAGMA table_info(tiles)').all().map(row => row.name);
    if (!['x', 'y', 'z', 'image'].every(name => columns.includes(name))) throw new Error('В таблице tiles отсутствуют необходимые поля x, y, z или image.');
    const stats = check.prepare('SELECT COUNT(*) AS count, MIN(z) AS minZoom, MAX(z) AS maxZoom FROM tiles').get();
    if (!Number(stats.count)) throw new Error('В базе нет тайлов.');
    const integrity = check.prepare('PRAGMA quick_check').get();
    if (integrity?.quick_check !== 'ok') throw new Error('Проверка целостности SQLite не пройдена.');
    const sample = check.prepare('SELECT image FROM tiles WHERE image IS NOT NULL LIMIT 1').get();
    const bytes = sample?.image ? Buffer.from(sample.image) : Buffer.alloc(0);
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error('Образец тайла не является JPEG.');
    check.close(); check = null;
    const folder = path.join(app.getPath('userData'), 'maps');
    fs.mkdirSync(folder, { recursive: true });
    const target = path.join(folder, 'mende-yaroslavl.sqlitedb');
    try { if (yaroslavlMendeDb) yaroslavlMendeDb.close(); } catch {}
    yaroslavlMendeDb = null; yaroslavlMendeDbPath = '';
    fs.copyFileSync(source, target);
    return { installed: true, fileName: path.basename(target), bytes: fs.statSync(target).size, ...stats };
  } finally { try { if (check) check.close(); } catch {} }
});

ipcMain.handle('maps:yaroslavl-mende-status', async () => {
  const file = path.join(app.getPath('userData'), 'maps', 'mende-yaroslavl.sqlitedb');
  try {
    const db = getYaroslavlMendeDb();
    if (!db) return { installed: false, file };
    const stats = db.prepare('SELECT COUNT(*) AS count, MIN(z) AS minZoom, MAX(z) AS maxZoom, MIN(x) AS minX, MAX(x) AS maxX, MIN(y) AS minY, MAX(y) AS maxY FROM tiles').get();
    const integrity = db.prepare('PRAGMA quick_check').get();
    return { installed: true, valid: integrity?.quick_check === 'ok' && Number(stats.count) > 0, integrity: integrity?.quick_check || 'ошибка', bytes: fs.statSync(file).size, file, ...stats };
  } catch (error) { return { installed: true, valid: false, file, error: String(error && error.message || error) }; }
});

ipcMain.handle('maps:don1865-status', async () => {
  const file = path.join(app.getPath('userData'), 'maps', 'voysko-donskoe-1865.sqlitedb');
  try {
    const db = getDon1865Db();
    if (!db) return { installed: false, file };
    const stats = db.prepare('SELECT COUNT(*) AS count, MIN(z) AS minZoom, MAX(z) AS maxZoom FROM tiles').get();
    const integrity = db.prepare('PRAGMA quick_check').get();
    return { installed: true, valid: integrity?.quick_check === 'ok' && Number(stats.count) > 0, integrity: integrity?.quick_check || 'ошибка', bytes: fs.statSync(file).size, file, ...stats };
  } catch (error) { return { installed: true, valid: false, file, error: String(error && error.message || error) }; }
});

ipcMain.handle('maps:delete', async (_event, fileName) => {
  const allowed = new Set(['mende-tver.sqlitedb', 'voysko-donskoe-1865.sqlitedb', 'mende-yaroslavl.sqlitedb']);
  if (!allowed.has(String(fileName))) throw new Error('Удаление этого файла запрещено.');
  const target = path.join(app.getPath('userData'), 'maps', fileName);
  if (fileName === 'mende-tver.sqlitedb') {
    try { if (mendeDb) mendeDb.close(); } catch {}
    mendeDb = null; mendeDbPath = '';
  } else if (fileName === 'mende-yaroslavl.sqlitedb') {
    try { if (yaroslavlMendeDb) yaroslavlMendeDb.close(); } catch {}
    yaroslavlMendeDb = null; yaroslavlMendeDbPath = '';
  } else {
    try { if (don1865Db) don1865Db.close(); } catch {}
    don1865Db = null; don1865DbPath = '';
  }
  await fs.promises.rm(target, { force: true });
  return { deleted: true, fileName };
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


function cleanResearchText(value, max = 500) {
  return String(Array.isArray(value) ? value.join(' ') : value || '')
    .replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}
async function fetchResearchJson(url, options = {}) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(18000) });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json();
}
async function searchResearchOverpass(endpoint, name, bbox, provider) {
  try {
    const escaped = name.replace(/[.*+?^$|(){}[\]\\]/g, '\\$&').replace(/"/g, '\\"');
    const box = bbox.join(',');
    const query = '[out:json][timeout:15];(nwr["name"~"(?i)' + escaped + '"](' + box + ');nwr["old_name"~"(?i)' + escaped + '"](' + box + ');nwr["alt_name"~"(?i)' + escaped + '"](' + box + '););out tags;';
    const data = await fetchResearchJson(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'ArhivKopatelya/2.5' },
      body: 'data=' + encodeURIComponent(query)
    });
    return (data.elements || []).slice(0, 8).map(el => {
      const tags = el.tags || {};
      const title = tags.name || tags.old_name || tags.alt_name || 'Объект без названия';
      const start = tags.start_date || tags['start_date:edtf'] || '';
      const end = tags.end_date || tags['end_date:edtf'] || '';
      const date = start || end ? (start || 'дата неизвестна') + ' — ' + (end || 'конец не указан') : 'Датировка не указана';
      const details = [tags.place, tags.historic, tags.description].filter(Boolean).join('; ');
      return {
        provider, title: cleanResearchText(title, 180),
        description: cleanResearchText((details ? details + '. ' : '') + (provider === 'OpenHistoricalMap' ? 'Историческая картографическая запись; полнота покрытия ограничена.' : 'Современная картографическая запись; тождество историческому поселению не установлено.'), 450),
        date, objectType: el.type, objectId: el.id,
        url: (provider === 'OpenHistoricalMap' ? 'https://www.openhistoricalmap.org/' : 'https://www.openstreetmap.org/') + el.type + '/' + el.id
      };
    });
  } catch { return []; }
}
ipcMain.handle('ai:archive-research', async (_event, payload) => {
  const area = cleanResearchText(payload && payload.area, 120);
  const regionKey = String(payload && payload.region || '');
  const regions = {
    tver: { label: 'Тверская область', queries: ['Тверская губерния список населённых мест', 'Тверская губерния памятная книжка', 'Тверская губерния исторические деревни'], bbox: [55.0, 30.0, 60.5, 37.5] },
    moscow: { label: 'Московская область и Московская губерния', queries: ['Московская губерния список населённых мест', 'Московская губерния памятная книжка', 'Московская губерния исторические деревни'], bbox: [54.0, 35.0, 57.5, 41.0] },
    rostov: { label: 'Ростовская область и Область Войска Донского', queries: ['Область Войска Донского список населённых мест', 'Донская область памятная книжка', 'Область Войска Донского станицы хутора'], bbox: [45.5, 38.0, 50.5, 44.5] },
    vladivostok: { label: 'Владивосток и Приморский край', queries: ['Приморская область список населённых мест', 'Приморская область исторические поселения', 'Владивосток Приморье старые карты справочник'], bbox: [42.0, 130.0, 49.0, 136.0] }
  };
  const region = regions[regionKey];
  if (!region || area.length < 2) throw new Error('Укажи регион и название района или населённого пункта.');
  const clueLabels = { road:'старая дорога или развилка', water:'близость реки или водоёма', field:'необычные границы полей', yard:'следы дворов или группы построек', mill:'мельница или плотина', church:'церковь, часовня или кладбище', multi:'объект присутствует на ранней карте и отсутствует на поздней', relief:'террасы или изменения рельефа' };
  const clues = Array.isArray(payload.clues) ? payload.clues.filter(x => Object.prototype.hasOwnProperty.call(clueLabels, x)).slice(0, 8) : [];
  const terrainRaw = payload.terrain && typeof payload.terrain === 'object' ? payload.terrain : null;
  const nullableNumber = value => value === null || value === undefined || value === '' ? null : (Number.isFinite(Number(value)) ? Number(value) : null);
  const terrain = terrainRaw ? {
    sampleCount: Math.max(0, Math.min(49, Number(terrainRaw.sampleCount) || 0)),
    minElevation: nullableNumber(terrainRaw.minElevation),
    maxElevation: nullableNumber(terrainRaw.maxElevation),
    meanElevation: nullableNumber(terrainRaw.meanElevation),
    reliefRange: nullableNumber(terrainRaw.reliefRange),
    waterGridHits: Math.max(0, Math.min(25, Number(terrainRaw.waterGridHits) || 0)),
    waterGridTotal: Math.max(0, Math.min(25, Number(terrainRaw.waterGridTotal) || 0)),
    samplingArea: cleanResearchText(terrainRaw.samplingArea || 'не указана', 40)
  } : null;
  const satelliteCandidates = Array.isArray(payload.satelliteCandidates) ? payload.satelliteCandidates.slice(0, 12).map(x => ({
    confidence: Math.max(0, Math.min(1, Number(x.confidence) || 0)),
    evidence: cleanResearchText(x.evidence || 'Визуальный кандидат без описания', 260)
  })) : [];
  const searchTerms = region.queries.map(term => area + ' ' + term);
  if (clues.includes('church')) searchTerms.push(area + ' приход церковь церковный приход историческое описание');
  if (clues.includes('mill')) searchTerms.push(area + ' мельница водяная мельница плотина переправа историческое описание');
  if (clues.includes('multi')) searchTerms.push(area + ' исчезнувшие деревни старые населённые места исторические карты');
  const uniqueTerms = [...new Set(searchTerms)].slice(0, 5);
  const archiveBatches = await Promise.all(uniqueTerms.map(async term => {
    const [ia, books] = await Promise.all([
      fetchResearchJson('https://archive.org/advancedsearch.php?q=' + encodeURIComponent('(' + term + ') AND mediatype:texts') + '&fl[]=identifier,title,description,year,date&rows=4&page=1&output=json').catch(() => null),
      fetchResearchJson('https://www.googleapis.com/books/v1/volumes?q=' + encodeURIComponent(term) + '&maxResults=4&printType=books').catch(() => null)
    ]);
    const found = [];
    for (const d of ia?.response?.docs || []) found.push({
      provider: 'Internet Archive', title: cleanResearchText(d.title || d.identifier, 180),
      description: cleanResearchText(d.description || 'Оцифрованное историческое издание.', 450),
      date: cleanResearchText(d.year || d.date || '', 40),
      url: 'https://archive.org/details/' + encodeURIComponent(d.identifier)
    });
    for (const v of books?.items || []) {
      const info = v.volumeInfo || {};
      found.push({
        provider: 'Google Books', title: cleanResearchText(info.title || 'Без названия', 180),
        description: cleanResearchText(info.description || 'Библиографическая запись книги.', 450),
        date: cleanResearchText(info.publishedDate || '', 40),
        url: info.infoLink || ('https://books.google.com/books?id=' + encodeURIComponent(v.id))
      });
    }
    return found;
  }));
  const [historicalMap, currentMap] = await Promise.all([
    searchResearchOverpass('https://overpass-api.openhistoricalmap.org/api/interpreter', area, region.bbox, 'OpenHistoricalMap'),
    searchResearchOverpass('https://overpass-api.de/api/interpreter', area, region.bbox, 'OpenStreetMap')
  ]);
  const allSources = [...archiveBatches.flat(), ...historicalMap, ...currentMap];
  const seen = new Set();
  const sources = allSources.filter(item => {
    const key = item.provider + '|' + item.title + '|' + item.date;
    if (seen.has(key)) return false;
    seen.add(key); return true;
  }).slice(0, 24);
  const prompt = [
    'Ты историко-библиографический помощник. Отвечай по-русски.',
    'Не выдумывай названия деревень, документы, даты, архивные шифры, координаты, дороги, развилки, реки или исторические события.',
    'В этой версии каталоги дают только библиографические метаданные и картографические теги, полный текст книг и архивных дел не загружается. Поэтому в разделе «Подтверждённые записи» всегда пиши, что подтверждённых исторических записей в полученном наборе данных нет. Не заявляй, что деревня упоминается в документе XVII века или любого другого периода, если полного текста документа нет.',
    'Ни одна запись не считается подтверждением исторического факта только потому, что она появилась в поисковой выдаче. Называй их библиографическими кандидатами для ручной проверки.',
    'Отмеченные признаки — это наблюдения пользователя, а не подтверждённые факты. Не превращай отметку «старая дорога» в утверждение, что дорога существовала исторически.',
    'Не выводи из пользовательских заметок и отметок несуществующие архивные документы или картографические объекты.',
    'Отсутствие результата в каталоге не доказывает, что поселения не существовало или исчезло.',
    'Сопоставляй библиографические записи, спутниковые визуальные наблюдения, рельеф и водную сеть, но не складывай признаки в выдуманную вероятность.',
    'Современная гидрография не равна историческому руслу. Ровная поверхность сама по себе не доказывает поселение.',
    'Спутниковые кандидаты получены локальной моделью компьютерного зрения и могут быть ошибочными. Не подтверждай по ним возраст, назначение или историческое название.',
    'Раздели ответ на: библиографические кандидаты; картографические совпадения; природный контекст; визуальные гипотезы; что проверить дальше; ограничения. Если фактических подтверждений нет, прямо напиши: «Подтверждённых записей в полученных данных нет».',
    'Не указывай точные координаты, маршруты к археологическим объектам и не предлагай копать на памятниках или охраняемых территориях.',
    'Регион: ' + region.label, 'Запрос: ' + area, 'Период: ' + cleanResearchText(payload.period || 'не указан', 80),
    'Отмеченные пользователем наблюдения (не доказательства): ' + (clues.map(x => clueLabels[x]).join(', ') || 'не указаны'),
    'Данные рельефа (числовые измерения DEM): ' + JSON.stringify(terrain),
    'Сбор рельефа: ' + cleanResearchText(payload.terrainError || (terrain ? 'ошибка не сообщена' : 'данные не получены'), 180),
    'Число точек с высотами: ' + (terrain ? terrain.sampleCount : 0),
    'Современные водные объекты, замеченные в видимых слоях карты: ' + (terrain ? terrain.waterGridHits + '/' + (terrain.waterGridTotal || 25) : 'нет данных; это не означает отсутствие рек'),
    'Спутниковые кандидаты локального компьютерного зрения: ' + JSON.stringify(satelliteCandidates),
    'Область сбора DEM: ' + (terrain && terrain.samplingArea || 'не определена'),
    'Выделенная пользователем зона: ' + (payload.selectedZone ? 'да' : 'нет'),
    'Заметки пользователя (наблюдения, не подтверждения): ' + cleanResearchText(payload.notes, 1000),
    'Найденные открытые записи (только библиографические/картографические кандидаты; не утверждай содержание полного документа): ' + JSON.stringify(sources)
  ].join('\n\n');
  const response = await fetch('http://127.0.0.1:11434/api/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(240000),
    body: JSON.stringify({
      model: 'qwen2.5vl:3b', stream: false,
      messages: [{ role: 'system', content: 'Ты аккуратный исследователь исторических источников. Не галлюцинируй факты, отделяй источники от гипотез и обозначай ограничения.' }, { role: 'user', content: prompt }],
      options: { temperature: 0.2, num_predict: 1400, num_ctx: 8192 }
    })
  });
  if (!response.ok) throw new Error('Локальная Ollama вернула HTTP ' + response.status + '. Проверь, что модель qwen2.5vl:3b установлена и Ollama запущена.');
  const data = await response.json();
  const rawAnalysis = String(data.message && data.message.content || '');
  const analysis = rawAnalysis.replace(/\\r\\n?/g, '\\n').replace(/[ \\t]+\\n/g, '\\n').replace(/\\n{3,}/g, '\\n\\n').trim().slice(0, 12000);
  if (!analysis) throw new Error('Локальная модель не вернула текстовый анализ.');
  return {
    model: 'Qwen 2.5 VL 3B · локально через Ollama',
    analysis, sources,
    contextUsed: {
      clues: clues.length, clueLabels: clues.map(x => clueLabels[x]),
      terrain: Boolean(terrain && terrain.sampleCount >= 8),
      terrainSamples: terrain ? terrain.sampleCount : 0,
      terrainError: cleanResearchText(payload.terrainError || '', 180),
      terrainArea: terrain ? terrain.samplingArea : 'нет данных',
      satelliteCandidates: satelliteCandidates.length,
      selectedZone: Boolean(payload.selectedZone)
    },
    searched: { internetArchive: true, googleBooks: true, openHistoricalMap: true, openStreetMap: true }
  };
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
    const integrity = db.prepare('PRAGMA quick_check').get();
    const valid = integrity?.quick_check === 'ok' && Number(stats.count) > 0;
    return { installed: true, valid, integrity: integrity?.quick_check || 'ошибка', bytes: fs.statSync(file).size, file, ...stats };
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
  protocol.handle('don1865', async request => {
    try {
      const url = new URL(request.url);
      if (url.hostname !== 'tiles') return new Response('', { status: 404 });
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts.length !== 3) return new Response('', { status: 404 });
      const z = Number(parts[0]), x = Number(parts[1]), y = Number(parts[2].replace(/\.jpg$/i, ''));
      if (![z, x, y].every(Number.isInteger) || z < 5 || z > 10 || x < 0 || y < 0) return new Response('', { status: 404 });
      const db = getDon1865Db();
      if (!db) return new Response('Don map database is not installed', { status: 404 });
      // The packaged SQLite uses inverted zoom levels: sqlite z = 17 - MapLibre z.
      const row = db.prepare('SELECT image FROM tiles WHERE x=? AND y=? AND z=? ORDER BY s LIMIT 1').get(x, y, 17 - z);
      if (!row || !row.image) return new Response('Don map tile not found', { status: 404 });
      const image = Buffer.from(row.image);
      if (image.length < 4 || image[0] !== 0xff || image[1] !== 0xd8) return new Response('Don map tile is invalid', { status: 500 });
      return new Response(image, { status: 200, headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=86400' } });
    } catch (error) {
      console.error('[Don1865] Tile handler failed:', error);
      return new Response('Don map tile handler failed', { status: 500 });
    }
  });
  protocol.handle('mendeyar', async request => {
    try {
      const url = new URL(request.url);
      if (url.hostname !== 'tiles') return new Response('', { status: 404 });
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts.length !== 3) return new Response('', { status: 404 });
      const z = Number(parts[0]), x = Number(parts[1]), y = Number(parts[2].replace(/\.jpg$/i, ''));
      if (![z, x, y].every(Number.isInteger) || z < 9 || z > 13 || x < 0 || y < 0) return new Response('', { status: 404 });
      const db = getYaroslavlMendeDb();
      if (!db) return new Response('Yaroslavl Mende database is not installed', { status: 404 });
      const row = db.prepare('SELECT image FROM tiles WHERE x=? AND y=? AND z=? ORDER BY rowid LIMIT 1').get(x, y, 17 - z);
      if (!row || !row.image) return new Response('Yaroslavl Mende tile not found', { status: 404 });
      const image = Buffer.from(row.image);
      if (image.length < 4 || image[0] !== 0xff || image[1] !== 0xd8) return new Response('Yaroslavl Mende tile is invalid', { status: 500 });
      return new Response(image, { status: 200, headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=86400' } });
    } catch (error) {
      console.error('[YaroslavlMende] Tile handler failed:', error);
      return new Response('Yaroslavl Mende tile handler failed', { status: 500 });
    }
  });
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