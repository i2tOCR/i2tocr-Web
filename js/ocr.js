const IMAGE_EXTENSIONS = /\.(avif|bmp|gif|heic|heif|jpe?g|png|tiff?|webp)$/i;
const IMAGE_MIME_TYPES = new Set([
  'image/avif', 'image/bmp', 'image/gif', 'image/heic', 'image/heif',
  'image/jpeg', 'image/png', 'image/tiff', 'image/webp', 'image/x-ms-bmp',
]);

export const languages = new Map([
  ['eng', 'English'], ['fas', 'Persian'], ['fas+eng', 'Persian + English'],
  ['fra', 'French'], ['deu', 'German'], ['jpn', 'Japanese'],
  ['chi_sim', 'Chinese (Simplified)'], ['ara', 'Arabic'], ['spa', 'Spanish'],
  ['por', 'Portuguese'], ['rus', 'Russian'],
]);

export function validateImage(file) {
  if (!file?.size) throw new Error('Choose a non-empty image.');
  const type = file.type.toLowerCase();
  if (!IMAGE_MIME_TYPES.has(type) && !(
    (!type || type === 'application/octet-stream') && IMAGE_EXTENSIONS.test(file.name)
  )) {
    throw new Error('Choose a supported image format, such as JPG, PNG or WebP.');
  }
}

export function describeText(text) {
  if (!text.length) return '';
  const characters = Array.from(text).length;
  const words = text.match(/\S+/gu)?.length ?? 0;
  return `${characters} ${characters === 1 ? 'char' : 'chars'} · ${words} ${words === 1 ? 'word' : 'words'}`;
}

function progressMessage({ status, progress }) {
  switch (status) {
    case 'loading tesseract core': return 'Loading engine…';
    case 'initializing tesseract': return 'Initializing…';
    case 'loading language traineddata': return 'Loading language data…';
    case 'initializing api': return 'Preparing…';
    case 'recognizing text': return `Recognizing… ${Math.round((progress ?? 0) * 100)}%`;
    default: return '';
  }
}

export async function recognizeInBrowser(file, language, { tesseract, signal, report }) {
  signal.throwIfAborted();
  if (!tesseract) throw new Error('Tesseract.js did not load. Check your connection and try again.');
  const worker = await tesseract.createWorker(language, 1, {
    logger(event) {
      const message = progressMessage(event);
      if (message && !signal.aborted) report(message);
    },
  });

  let abort;
  try {
    signal.throwIfAborted();
    const cancellation = new Promise((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
    });
    const result = await Promise.race([worker.recognize(file), cancellation]);
    return result.data.text.trim();
  } finally {
    if (abort) signal.removeEventListener('abort', abort);
    await worker.terminate().catch(() => {});
  }
}

const MAX_CLOUD_BYTES = 10 * 1024 * 1024;
const MAX_CLOUD_EDGE = 3000; // The OCR server uses this same limit before recognition.

async function prepareCloudImage(file, preview, signal) {
  // Reuse the preview so a large camera photo only needs to be decoded once.
  try {
    if (preview) await preview.decode();
  } catch {
    // The server can read some formats (e.g. TIFF) that browsers cannot preview.
    preview = null;
  }
  signal.throwIfAborted();
  const width = preview?.naturalWidth;
  const height = preview?.naturalHeight;
  if (!width || !height) {
    if (file.size <= MAX_CLOUD_BYTES) return file;
    throw new Error('Cannot resize this image. Choose a JPG, PNG or WebP file, or an image under 10 MB.');
  }

  const longest = Math.max(width, height);
  if (file.size <= MAX_CLOUD_BYTES && longest <= MAX_CLOUD_EDGE) return file;

  const canvas = document.createElement('canvas');
  let scale = Math.min(1, MAX_CLOUD_EDGE / longest);
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const context = canvas.getContext('2d');
      if (!context) break;
      context.fillStyle = 'white';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(preview, 0, 0, canvas.width, canvas.height);
      const jpeg = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.9));
      signal.throwIfAborted();
      if (jpeg?.type === 'image/jpeg' && jpeg.size > 0 && jpeg.size <= MAX_CLOUD_BYTES) {
        return new File([jpeg], 'image.jpg', { type: jpeg.type });
      }
      scale *= 0.8;
    }
  } finally {
    canvas.width = canvas.height = 0;
  }
  throw new Error('Could not fit this image within the 10 MB Cloud OCR limit. Crop it and try again.');
}

async function readResponse(response) {
  if (response.status === 413) throw new Error('Too large for Cloud OCR. Crop the image and try again.');
  let body;
  try {
    body = await response.json();
  } catch (error) {
    if (error.name === 'AbortError' || error.name === 'TimeoutError') throw error;
    throw new Error(response.ok ? 'The OCR server returned an unreadable response.' : `OCR server error (HTTP ${response.status}).`);
  }
  if (!response.ok || body?.status === 'failure') {
    const detail = typeof body?.detail === 'string' && body.detail;
    throw new Error(detail || `OCR server error (HTTP ${response.status}).`);
  }
  if (body?.status === 'success' && typeof body.data?.text === 'string') return { text: body.data.text.trim() };
  if (body?.status === 'processing') return { taskId: body.task_id };
  throw new Error('The OCR server returned an unexpected response.');
}

function delay(milliseconds, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, milliseconds);
    function abort() {
      clearTimeout(timeout);
      reject(signal.reason);
    }
    signal.addEventListener('abort', abort, { once: true });
  });
}

export async function recognizeInCloud(file, language, {
  endpoint, signal, report, preview, request = globalThis.fetch, timeout = 90_000, pollInterval = 800,
}) {
  const deadline = AbortSignal.timeout(timeout);
  const requestSignal = AbortSignal.any([signal, deadline]);
  requestSignal.throwIfAborted();
  try {
    if (preview) report('Preparing image…');
    const upload = await prepareCloudImage(file, preview, requestSignal);
    requestSignal.throwIfAborted();
    const form = new FormData();
    form.set('file', upload);
    form.set('lang', language);
    form.set('config', '--psm 6');
    report('Sending to server…');
    const response = await request(endpoint, { method: 'POST', body: form, signal: requestSignal });
    let result = await readResponse(response);
    if ('text' in result) return result.text;
    if (typeof result.taskId !== 'string' || !result.taskId.trim() || /^\.{1,2}$/.test(result.taskId)) {
      throw new Error('The OCR server did not return a job ID.');
    }
    const taskURL = new URL(endpoint);
    taskURL.pathname = `${taskURL.pathname.replace(/\/sync\/?$/, '').replace(/\/$/, '')}/${encodeURIComponent(result.taskId)}`;
    report('Processing on server…');
    do {
      await delay(pollInterval, requestSignal);
      result = await readResponse(await request(taskURL.href, { signal: requestSignal }));
    } while (!('text' in result));
    return result.text;
  } catch (error) {
    if (deadline.aborted && !signal.aborted) throw new Error('OCR timed out. Try again with a smaller image.');
    throw error;
  }
}
