import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
import { test } from 'node:test';
import { supportEmail } from '../../js/site.js';

const pages = ['index.html', 'privacy-policy.html', 'support.html', 'download.html'];
const root = new URL('../../', import.meta.url);
const read = file => readFile(new URL(file, root), 'utf8');

test('support draft keeps user text in the encoded body and the recipient fixed', () => {
  const url = new URL(supportEmail({
    subject: ' OCR & text\r\nBcc: other@example.test ', message: 'سلام + ?\nSecond line',
    name: 'Example User', email: 'user+reply@example.test',
  }));
  assert.equal(url.protocol, 'mailto:');
  assert.equal(url.pathname, 'info-i2tocr@bardouei.space');
  assert.equal(url.searchParams.get('subject'), 'OCR & text Bcc: other@example.test');
  assert.equal(url.searchParams.get('body'), 'سلام + ?\nSecond line\r\n\r\nExample User\r\nReply to: user+reply@example.test');
  assert.deepEqual([...url.searchParams.keys()], ['subject', 'body']);
});

test('all pages have unique IDs and existing local links, assets, and fragment targets', async () => {
  const html = Object.fromEntries(await Promise.all(pages.map(async page => [page, await read(page)])));
  for (const [page, text] of Object.entries(html)) {
    const ids = [...text.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
    assert.equal(new Set(ids).size, ids.length, `${page} contains duplicate IDs`);
    for (const [, href] of text.matchAll(/\b(?:href|src)="([^"]+)"/g)) {
      if (/^(?:https?:|mailto:|data:)/i.test(href)) continue;
      const [path, fragment] = href.split('#');
      if (path) await access(new URL(path, root));
      if (fragment) assert.ok(html[path || page].includes(`id="${fragment}"`), `${page} has a missing #${fragment} target`);
    }
  }
});

test('OCR controls start in their accessible default state and support has a fallback contact', async () => {
  const home = await read('index.html');
  const support = await read('support.html');
  const privacy = await read('privacy-policy.html');
  assert.match(home, /id="tab-tesseract" aria-pressed="true"/);
  assert.match(home, /id="workspace" hidden/);
  assert.match(home, /<dialog[^>]+aria-labelledby="language-title"/);
  assert.match(home, /id="lang-select"[^>]+required/);
  assert.match(home, /aria-label="Extracted text"\s+dir="auto"/);
  assert.match(support, /<noscript>.*mailto:info-i2tocr@bardouei\.space/);
  assert.match(privacy, /local scan history/);
});

test('all pages link to the iPhone download and only the download page links to TestFlight', async () => {
  const link = 'https://testflight.apple.com/join/UXN1cC7s';
  for (const page of pages) {
    const body = await read(page);
    assert.match(body, /href="download\.html"/);
    assert.doesNotMatch(body, /iOS app coming soon/i);
    assert.equal(body.includes(link), page === 'download.html');
  }
  const docker = await read('Dockerfile');
  assert.match(docker, /COPY .*download\.html \/srv\//);
  assert.match(docker, /COPY images\/ \/srv\/images\//);
});
