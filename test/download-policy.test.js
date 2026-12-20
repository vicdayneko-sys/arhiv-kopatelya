'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { isAllowedDownloadUrl, resolveAllowedRedirect } = require('../download-policy');

test('accepts trusted HTTPS origins and their subdomains', () => {
  for (const host of ['github.com', 'githubusercontent.com', 'huggingface.co', 'hf.co']) {
    assert.equal(isAllowedDownloadUrl('https://' + host + '/file'), true);
    for (let i = 0; i < 25; i++) {
      assert.equal(isAllowedDownloadUrl('https://cdn-' + i + '.' + host + '/file'), true);
    }
  }
});

test('rejects spoofed hosts, insecure protocols, credentials and unusual ports', () => {
  const invalid = [
    'http://huggingface.co/file', 'ftp://huggingface.co/file',
    'https://huggingface.co.evil.example/file',
    'https://evilhuggingface.co/file', 'https://github.com.evil.example/file',
    'https://user:pass@huggingface.co/file', 'https://huggingface.co:8443/file',
    'file:///C:/secret', 'not a URL'
  ];
  for (const value of invalid) assert.equal(isAllowedDownloadUrl(value), false, value);
  for (let i = 0; i < 100; i++) {
    assert.equal(isAllowedDownloadUrl('https://fake-' + i + '.example.net/file'), false);
  }
});

test('resolves allowed redirects and blocks cross-domain or downgraded redirects', () => {
  const base = new URL('https://huggingface.co/datasets/example/file');
  assert.equal(resolveAllowedRedirect('/download/file', base).hostname, 'huggingface.co');
  assert.equal(resolveAllowedRedirect('https://cas-bridge.xethub.hf.co/blob', base).hostname, 'cas-bridge.xethub.hf.co');
  assert.throws(() => resolveAllowedRedirect('https://evil.example/file', base), /неразрешённый HTTPS-хост/);
  assert.throws(() => resolveAllowedRedirect('http://hf.co/file', base), /неразрешённый HTTPS-хост/);
});
