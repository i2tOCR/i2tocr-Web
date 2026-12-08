import { expect, test } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const root = new URL('../../', import.meta.url);
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aM1sAAAAASUVORK5CYII=', 'base64');
const image = { name: 'scan.png', mimeType: 'image/png', buffer: png };
const files = new Set(['/index.html', '/support.html', '/privacy-policy.html', '/css/style.css', '/js/ocr.js', '/js/script.js', '/js/site.js']);
const cloud = 'https://ocr.bardouei.space/web/ocr/sync';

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
      const path = url.pathname === '/' ? '/index.html' : url.pathname;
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
      headers: { 'Access-Control-Allow-Origin': '*' },
      json: { status: 'success', data: { text: 'ابر OCR' } },
    });
  });
  await page.goto('/');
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
    headers: { 'Access-Control-Allow-Origin': '*' },
    json: { detail: 'Missing or invalid API key.' },
  }));
  await page.goto('/');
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
