const { app, BrowserWindow, shell, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const https = require('https');
const { pipeline } = require('stream/promises');

const allowedHosts = new Set([
  'github.com', 'objects.githubusercontent.com',
  'release-assets.githubusercontent.com'
]);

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
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });