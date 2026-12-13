import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeText, recognizeInBrowser, recognizeInCloud, validateImage } from '../../js/ocr.js';

const image = new File(['mock-image'], 'scan.png', { type: 'image/png' });
const endpoint = 'https://api.example.test/ocr/sync';
const success = text => Response.json({ status: 'success', data: { text } });

function cloudOptions(request, options = {}) {
  return { endpoint, signal: new AbortController().signal, report() {}, request, ...options };
}

test('validates image MIME, empty files, and extensions when MIME is unavailable', () => {
  assert.doesNotThrow(() => validateImage(image));
  assert.doesNotThrow(() => validateImage(new File(['mock'], 'scan.HEIC')));
  assert.doesNotThrow(() => validateImage(new File(['mock'], 'scan.jpeg', { type: 'application/octet-stream' })));
  assert.throws(() => validateImage(new File([], 'scan.png', { type: 'image/png' })), /non-empty/);
  assert.throws(() => validateImage(new File(['<html>'], 'scan.png', { type: 'text/html' })), /supported image/);
  assert.throws(() => validateImage(new File(['mock'], 'scan')), /supported image/);
  assert.throws(() => validateImage(new File(['mock'], 'scan.svg', { type: 'image/svg+xml' })), /supported image/);
  assert.throws(() => validateImage(null), /non-empty/);
});

test('counts Unicode code points and whitespace-delimited words', () => {
  assert.equal(describeText(''), '');
  assert.equal(describeText('👀'), '1 char · 1 word');
  assert.equal(describeText('سلام\nOCR  👀'), '11 chars · 3 words');
  assert.equal(describeText('\n '), '2 chars · 0 words');
});

test('browser OCR configures language, relays progress, trims text, and terminates the worker', async () => {
  let terminated = 0;
  const messages = [];
  const tesseract = { async createWorker(language, oem, { logger }) {
    assert.equal(language, 'fas+eng');
    assert.equal(oem, 1);
    for (const status of ['loading tesseract core', 'initializing tesseract', 'loading language traineddata', 'initializing api', 'ignored']) logger({ status });
    logger({ status: 'recognizing text', progress: 0.42 });
    return {
      async recognize(file) { assert.equal(file, image); return { data: { text: '  سلام OCR\n' } }; },
      async terminate() { terminated += 1; },
    };
  } };
  const result = await recognizeInBrowser(image, 'fas+eng', {
    tesseract, signal: new AbortController().signal, report: message => messages.push(message),
  });
  assert.equal(result, 'سلام OCR');
  assert.deepEqual(messages, ['Loading engine…', 'Initializing…', 'Loading language data…', 'Preparing…', 'Recognizing… 42%']);
  assert.equal(terminated, 1);
});

test('browser OCR tears down the worker on recognition error and keeps the original error', async () => {
  let terminated = false;
  const tesseract = { async createWorker() {
    return {
      async recognize() { throw new Error('Bad image data'); },
      async terminate() { terminated = true; throw new Error('Termination failed'); },
    };
  } };
  await assert.rejects(recognizeInBrowser(image, 'eng', { tesseract, signal: new AbortController().signal }), /Bad image data/);
  assert.equal(terminated, true);
});

test('browser OCR fails with a clear error when its library is unavailable', async () => {
  await assert.rejects(recognizeInBrowser(image, 'eng', { signal: new AbortController().signal }), /did not load/);
});

test('browser OCR stops the worker when cancelled while recognition is pending', async () => {
  const controller = new AbortController();
  let terminated = 0;
  let started;
  const recognitionStarted = new Promise(resolve => { started = resolve; });
  const tesseract = { async createWorker() {
    return {
      recognize() { started(); return new Promise(() => {}); },
      async terminate() { terminated += 1; },
    };
  } };
  const operation = recognizeInBrowser(image, 'eng', { tesseract, signal: controller.signal });
  await recognitionStarted;
  controller.abort();
  await assert.rejects(operation, { name: 'AbortError' });
  assert.equal(terminated, 1);
});

test('browser OCR terminates a worker that starts after cancellation', async () => {
  const controller = new AbortController();
  let terminated = 0;
  const tesseract = { async createWorker() {
    controller.abort();
    return {
      recognize() { assert.fail('Aborted recognition must not start'); },
      async terminate() { terminated += 1; },
    };
  } };
  await assert.rejects(recognizeInBrowser(image, 'eng', { tesseract, signal: controller.signal }), { name: 'AbortError' });
  assert.equal(terminated, 1);
});

test('cloud OCR sends multipart fields and returns trimmed Unicode', async () => {
  const result = await recognizeInCloud(image, 'fas', cloudOptions(async (url, options) => {
    assert.equal(url, endpoint);
    assert.equal(options.method, 'POST');
    assert.equal(options.body.get('file'), image);
    assert.equal(options.body.get('lang'), 'fas');
    assert.equal(options.body.get('config'), '--psm 6');
    assert.equal(options.signal.aborted, false);
    return success('  فارسی  ABC  ');
  }));
  assert.equal(result, 'فارسی  ABC');
});

test('cloud OCR can poll a legacy processing response until it succeeds', async () => {
  const urls = [];
  const progress = [];
  const result = await recognizeInCloud(image, 'eng', cloudOptions(async url => {
    urls.push(url);
    if (urls.length === 1) return Response.json({ status: 'processing', task_id: 'job/42' });
    if (urls.length === 2) return Response.json({ status: 'processing' });
    return success('poll result');
  }, { pollInterval: 0, report: message => progress.push(message) }));
  assert.deepEqual(urls, [endpoint, 'https://api.example.test/ocr/job%2F42', 'https://api.example.test/ocr/job%2F42']);
  assert.deepEqual(progress, ['Sending to server…', 'Processing on server…']);
  assert.equal(result, 'poll result');
});

test('cloud OCR displays API errors and distinguishes non-JSON responses', async () => {
  const cases = [
    [Response.json({ detail: 'Too large' }, { status: 413 }), /Too large/],
    [Response.json({ status: 'failure', detail: 'Cannot read this image' }), /Cannot read this image/],
    [Response.json({ detail: [{ msg: 'bad data' }] }, { status: 422 }), /HTTP 422/],
    [new Response('<html>', { status: 503 }), /HTTP 503/],
    [new Response('<html>'), /unreadable response/],
    [Response.json({ status: 'processing' }), /job ID/],
    [Response.json({ status: 'success', data: {} }), /unexpected response/],
  ];
  for (const [response, error] of cases) {
    await assert.rejects(recognizeInCloud(image, 'eng', cloudOptions(async () => response)), error);
  }
  assert.equal(await recognizeInCloud(image, 'eng', cloudOptions(async () => success('   '))), '');
});

test('cloud OCR stops polling when cancelled, and reports a separate deadline error', async () => {
  const controller = new AbortController();
  let polls = 0;
  const operation = recognizeInCloud(image, 'eng', cloudOptions(async () => {
    if (polls++ > 0) assert.fail('Cancelled operation must not poll');
    return Response.json({ status: 'processing', task_id: 'job' });
  }, {
    signal: controller.signal,
    report: message => { if (message === 'Processing on server…') controller.abort(); },
  }));
  await assert.rejects(operation, { name: 'AbortError' });
  assert.equal(polls, 1);
  const timedOut = recognizeInCloud(image, 'eng', cloudOptions(async () => (
    Response.json({ status: 'processing', task_id: 'job' })
  ), { timeout: 15, pollInterval: 100 }));
  await assert.rejects(timedOut, /timed out/);
});

test('cloud OCR never sends an oversized image the browser cannot decode', async () => {
  const size = 10 * 1024 * 1024;
  const preview = { async decode() { throw new Error('Unsupported format'); } };
  const upload = new File([new Uint8Array(size + 1)], 'scan.tif', { type: 'image/tiff' });
  await assert.rejects(recognizeInCloud(upload, 'eng', cloudOptions(
    () => assert.fail('Unexpected upload'), { preview },
  )), /Cannot resize/);

  const allowed = new File([upload.slice(0, size)], 'scan.tif', { type: 'image/tiff' });
  await recognizeInCloud(allowed, 'eng', cloudOptions(async (_, options) => {
    assert.equal(options.body.get('file'), allowed);
    return success('OK');
  }, { preview }));
});

test('cancelling while decoding the preview prevents any cloud upload', async () => {
  const controller = new AbortController();
  const preview = { async decode() { controller.abort(); } };
  await assert.rejects(recognizeInCloud(image, 'fas', cloudOptions(
    () => assert.fail('Unexpected upload'), { preview, signal: controller.signal },
  )), { name: 'AbortError' });
});
