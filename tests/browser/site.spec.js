import { expect, test } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const root = new URL('../../', import.meta.url);
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aM1sAAAAASUVORK5CYII=', 'base64');
const image = { name: 'scan.png', mimeType: 'image/png', buffer: png };
const files = new Set(['/index.html', '/download.html', '/images/ios-icon.png', '/images/testflight.png', '/support.html', '/privacy-policy.html', '/css/style.css', '/js/ocr.js', '/js/script.js', '/js/site.js']);
const cloud = 'https://i2tocr.test/i2t/api/ocr/sync';

const ocrStub = `window.ocrCalls = [];
window.ocrTerminated = 0;
window.Tesseract = { async createWorker(language, _, { logger }) {
  return {
    async recognize() {
      window.ocrCalls.push(language);
      logger({ status: 'recognizing text', progress: 0.6 });
      if (window.holdOCR) await new Promise(resolve => { window.completeOCR = resolve; });
      if (window.failOCR) throw new Error('Bad image data');
      return { data: { text: language === 'fas' ? 'سلام دنیا' : 'Hello OCR' } };
    },
    async terminate() { window.ocrTerminated += 1; },
  };
} };`;

test.beforeEach(async ({ page }) => {
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname === 'i2tocr.test') {
      const relativePath = url.pathname.replace(/^\/i2t\//, '/');
      const path = relativePath === '/' ? '/index.html' : relativePath;
      if (files.has(path)) return route.fulfill({ path: fileURLToPath(new URL(path.slice(1), root)) });
    }
    if (url.hostname === 'cdn.jsdelivr.net' && url.pathname.includes('tesseract.js')) {
      return route.fulfill({ contentType: 'text/javascript', body: ocrStub });
    }
    return route.abort();
  });
});

test('loads the homepage, recognizes text, reruns in Persian, and resets', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Tesseract.js' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByLabel('Choose an image').setInputFiles(image);
  const output = page.getByRole('textbox', { name: 'Extracted text' });
  await expect(output).toHaveValue('Hello OCR');
  await expect(page.getByAltText('Selected image')).toBeVisible();
  await expect(page.locator('#char-count')).toHaveText('9 chars · 2 words');

  await page.getByRole('button', { name: 'Run OCR Again' }).click();
  const dialog = page.getByRole('dialog', { name: 'Select language' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Text language').selectOption('fas');
  await dialog.getByRole('button', { name: 'Run OCR' }).click();
  await expect(output).toHaveValue('سلام دنیا');
  await expect(output).toHaveAttribute('dir', 'auto');
  expect(await page.evaluate(() => window.ocrCalls)).toEqual(['eng', 'fas']);
  expect(await page.evaluate(() => window.ocrTerminated)).toBe(2);
  await page.getByRole('button', { name: 'New Scan' }).click();
  await expect(output).toBeHidden();
  await expect(page.getByLabel('Choose an image')).toBeFocused();
});

test('blocks invalid uploads and displays recognition errors away from the extracted text', async ({ page }) => {
  await page.goto('/');
  const input = page.getByLabel('Choose an image');
  await input.setInputFiles({ name: 'invalid.txt', mimeType: 'text/plain', buffer: Buffer.from('invalid') });
  await expect(page.getByRole('alert')).toContainText('supported image');
  await expect(page.getByRole('textbox', { name: 'Extracted text' })).toBeHidden();
  await page.evaluate(() => { window.failOCR = true; });
  await input.setInputFiles(image);
  await expect(page.getByRole('alert')).toHaveText('Bad image data');
  await expect(page.getByRole('textbox', { name: 'Extracted text' })).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Copy to clipboard' })).toBeDisabled();
  expect(await page.evaluate(() => window.ocrTerminated)).toBe(1);
});

test('drops an image and prevents a late result from restoring a reset scan', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => { window.holdOCR = true; });
  const dataTransfer = await page.evaluateHandle(({ bytes }) => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array(bytes)], 'drop.png', { type: 'image/png' }));
    return data;
  }, { bytes: [...png] });
  await page.locator('#upload-zone').dispatchEvent('drop', { dataTransfer });
  await expect(page.getByRole('status')).toHaveText('Recognizing text…');
  await expect.poll(() => page.evaluate(() => Boolean(window.completeOCR))).toBe(true);
  await page.getByRole('button', { name: 'New Scan' }).click();
  await page.evaluate(() => window.completeOCR());
  await expect.poll(() => page.evaluate(() => window.ocrTerminated)).toBe(1);
  await expect(page.getByRole('status')).toHaveText('Ready');
  await expect(page.getByRole('textbox', { name: 'Extracted text' })).toBeHidden();
});

test('requests consent before uploading to cloud and renders the synchronous API response', async ({ page }) => {
  let requests = 0;
  await page.route(cloud, route => {
    requests += 1;
    const request = route.request();
    expect(request.method()).toBe('POST');
    expect(request.headers()['content-type']).toContain('multipart/form-data');
    expect(request.postData()).toContain('fas+eng');
    return route.fulfill({
      json: { status: 'success', data: { text: 'ابر OCR' } },
    });
  });
  await page.goto('/i2t/');
  await page.getByRole('button', { name: 'OCR Cloud' }).click();
  await page.getByLabel('Choose an image').setInputFiles(image);
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Running cloud OCR sends this image to the OCR server.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  expect(requests).toBe(0);
  await page.getByRole('button', { name: 'Run OCR Again' }).click();
  await dialog.getByLabel('Text language').selectOption('fas+eng');
  await dialog.getByRole('button', { name: 'Run OCR' }).click();
  await expect(page.getByRole('textbox', { name: 'Extracted text' })).toHaveValue('ابر OCR');
  expect(requests).toBe(1);
});

test('reports cloud authorization errors and allows retrying in the browser', async ({ page }) => {
  await page.route(cloud, route => route.fulfill({
    status: 401,
    json: { detail: 'Missing or invalid API key.' },
  }));
  await page.goto('/i2t/');
  await page.getByRole('button', { name: 'OCR Cloud' }).click();
  await page.getByLabel('Choose an image').setInputFiles(image);
  await page.getByLabel('Text language').selectOption('fas');
  await page.getByRole('dialog').getByRole('button', { name: 'Run OCR' }).click();
  await expect(page.getByRole('alert')).toHaveText('Missing or invalid API key.');
  await page.getByRole('button', { name: 'Tesseract.js' }).click();
  await page.getByRole('button', { name: 'Run OCR Again' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Run OCR' }).click();
  await expect(page.getByRole('textbox', { name: 'Extracted text' })).toHaveValue('Hello OCR');
});

test('copies the current edited output and updates its character count', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: {
      async writeText(text) { window.copiedText = text; },
    } });
  });
  await page.goto('/');
  await page.getByLabel('Choose an image').setInputFiles(image);
  const output = page.getByRole('textbox', { name: 'Extracted text' });
  await expect(output).toHaveValue('Hello OCR');
  await output.fill('متن جدید 👀');
  await expect(page.locator('#char-count')).toHaveText('10 chars · 3 words');
  await page.getByRole('button', { name: 'Copy to clipboard' }).click();
  await expect(page.getByRole('status')).toHaveText('Text copied');
  expect(await page.evaluate(() => window.copiedText)).toBe('متن جدید 👀');
});

test('keeps navigation available and prepares a support draft without submitting a message', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('navigation').getByRole('link', { name: 'Support' }).click();
  await expect(page.getByRole('heading', { name: 'Contact Support' })).toBeVisible();
  const prepare = page.getByRole('button', { name: 'Prepare Email' });
  await prepare.click();
  const draft = page.getByRole('link', { name: 'Open email draft' });
  await expect(draft).toBeHidden();
  await page.getByLabel('Your Name').fill('Test User');
  await page.getByLabel('Email Address').fill('user@example.test');
  await page.getByLabel('Subject').fill('OCR & support');
  await page.getByLabel('Message', { exact: true }).fill('سلام');
  await prepare.click();
  await expect(draft).toBeVisible();
  const draftURL = new URL(await draft.getAttribute('href'));
  expect(draftURL.searchParams.get('subject')).toBe('OCR & support');
  expect(draftURL.searchParams.get('body')).toContain('سلام');
  await expect(page.getByLabel('Message', { exact: true })).toHaveValue('سلام');
  await expect(page).toHaveURL(/support\.html$/);
  await page.getByRole('navigation').getByRole('link', { name: 'Privacy' }).click();
  await expect(page.getByRole('heading', { name: 'Privacy Policy' })).toBeVisible();
  await expect(page.getByText(/in its local scan history/)).toBeVisible();
});

test('cloud OCR fits large images locally and keeps the selected original intact', async ({ page }) => {
  await page.addInitScript(() => {
    window.uploads = [];
    window.fetch = async (_, { body }) => {
      const file = body.get('file');
      const bitmap = await createImageBitmap(file);
      window.uploads.push({
        type: file.type, size: file.size, width: bitmap.width, height: bitmap.height,
        lang: body.get('lang'), config: body.get('config'),
      });
      bitmap.close();
      return Response.json({ status: 'success', data: { text: 'Ready' } });
    };
  });
  await page.goto('/i2t/');
  await page.locator('#tab-ocrcloud').click();
  const originalSize = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 3600;
    canvas.height = 1800;
    const context = canvas.getContext('2d');
    const pixels = context.createImageData(canvas.width, canvas.height);
    // Deterministic noise makes the PNG exceed 10 MiB without a binary test fixture.
    const words = new Uint32Array(pixels.data.buffer);
    let seed = 17;
    for (let i = 0; i < words.length; i++) {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      words[i] = 0xff000000 | (seed >>> 8);
    }
    context.putImageData(pixels, 0, 0);
    const png = await new Promise(resolve => canvas.toBlob(resolve));
    const data = new DataTransfer();
    data.items.add(new File([png], 'photo.png', { type: png.type }));
    const input = document.getElementById('file-input');
    input.files = data.files;
    input.dispatchEvent(new Event('change'));
    return png.size;
  });
  expect(originalSize).toBeGreaterThan(10 * 1024 * 1024);
  expect(await page.evaluate(() => window.uploads)).toEqual([]);
  await page.getByLabel('Text language').selectOption('fas+eng');
  await page.getByRole('dialog').getByRole('button', { name: 'Run OCR' }).click();
  await expect(page.locator('#text-output')).toHaveValue('Ready');
  const uploads = await page.evaluate(() => window.uploads);
  expect(uploads).toHaveLength(1);
  expect(uploads[0]).toMatchObject({
    type: 'image/jpeg', width: 3000, height: 1500, lang: 'fas+eng', config: '--psm 6',
  });
  expect(uploads[0].size).toBeLessThanOrEqual(10 * 1024 * 1024);
  expect(await page.locator('#file-input').evaluate(input => input.files[0].size)).toBe(originalSize);
});

test('visitors can reach the public TestFlight invitation and return to the OCR tool', async ({ page }) => {
  await page.goto('/i2t/');
  await page.getByRole('navigation').getByRole('link', { name: 'Get the iOS app' }).click();
  await expect(page).toHaveURL(/\/i2t\/download\.html$/);
  await expect(page.getByRole('heading', { name: 'I2TOCR for iPhone' })).toBeVisible();
  const invite = page.getByRole('link', { name: 'Join the TestFlight beta' });
  await expect(invite).toBeVisible();
  await expect(invite).toHaveAttribute('href', 'https://testflight.apple.com/join/UXN1cC7s');
  await expect(page.getByRole('link', { name: 'TestFlight app' })).toHaveAttribute('href', /apps\.apple\.com\/app\/testflight\/id899247664/);
  await expect.poll(() => page.evaluate(() => [...document.images].every(img => img.complete && img.naturalWidth > 0))).toBe(true);
  const qr = page.locator('.download-code');
  if (page.viewportSize().width <= 760) await expect(qr).toBeHidden();
  else await expect(qr).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('link', { name: 'Try OCR in your browser' }).click();
  await expect(page).toHaveURL(/\/i2t\/index\.html#ocr-tool$/);
});
