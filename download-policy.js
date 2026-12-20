'use strict';
const { URL } = require('node:url');
const TRUSTED_SUFFIXES = Object.freeze([
  'github.com',
  'githubusercontent.com',
  'huggingface.co',
  'hf.co'
]);

function isAllowedDownloadUrl(value) {
  let url;
  try { url = value instanceof URL ? value : new URL(String(value)); }
  catch { return false; }
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  if (url.port && url.port !== '443') return false;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  return TRUSTED_SUFFIXES.some(domain => host === domain || host.endsWith('.' + domain));
}

function resolveAllowedRedirect(location, currentUrl) {
  let target;
  try { target = new URL(String(location), currentUrl); }
  catch { throw new Error('Сервер вернул некорректный адрес перенаправления.'); }
  if (!isAllowedDownloadUrl(target)) {
    throw new Error('Перенаправление на неразрешённый HTTPS-хост запрещено: ' + target.hostname);
  }
  return target;
}

module.exports = { isAllowedDownloadUrl, resolveAllowedRedirect };
