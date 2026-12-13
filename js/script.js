import { describeText, languages, recognizeInBrowser, recognizeInCloud, validateImage } from './ocr.js?v=2';

const element = id => document.getElementById(id);
const fileInput = element('file-input');
const upload = element('upload-area');
const uploadZone = element('upload-zone');
const workspace = element('workspace');
const imagePreview = element('img-preview');
const output = element('text-output');
const count = element('char-count');
const loader = element('ocr-loading');
const progress = element('loading-text');
const status = element('status-text');
const errorMessage = element('ocr-error');
const runButton = element('btn-run-ocr');
const resetButton = element('btn-reset');
const copyButton = element('btn-copy');
const dialog = element('language-dialog');
const languageSelect = element('lang-select');
const endpoint = new URL(document.querySelector('meta[name="ocr-endpoint"]').content, document.baseURI).href;
const cloudLanguages = document.querySelector('meta[name="ocr-cloud-languages"]').content.split(',').map(code => code.trim());
const engineButton = {
  browser: element('tab-tesseract'),
  cloud: element('tab-ocrcloud'),
};

let engine = 'browser';
let file;
let previewURL;
let job;
let focusAfterDialog;
const lastLanguage = { browser: 'eng', cloud: '' };

function showError(message = '') {
  errorMessage.textContent = message;
  errorMessage.hidden = !message;
}

function updateTextControls() {
  count.textContent = describeText(output.value);
  copyButton.disabled = !output.value.trim() || Boolean(job);
}

function setProcessing(on, message = '') {
  loader.hidden = !on;
  progress.textContent = message;
  runButton.disabled = on;
  output.readOnly = on;
  workspace.setAttribute('aria-busy', String(on));
  updateTextControls();
}

function cancelJob() {
  job?.abort();
  job = undefined;
  setProcessing(false);
}

function replacePreview(image) {
  imagePreview.replaceChildren();
  if (previewURL) URL.revokeObjectURL(previewURL);
  previewURL = undefined;
  if (!image) return;

  previewURL = URL.createObjectURL(image);
  const preview = new Image();
  preview.alt = 'Selected image';
  preview.src = previewURL;
  imagePreview.append(preview);
}

function selectEngine(next) {
  if (engine === next) return;
  cancelJob();
  engine = next;
  for (const [mode, button] of Object.entries(engineButton)) {
    button.setAttribute('aria-pressed', String(mode === next));
  }
  const badge = element('engine-badge');
  badge.textContent = next === 'browser' ? 'Tesseract.js' : 'OCR Cloud';
  badge.classList.toggle('teal', next === 'browser');
  badge.classList.toggle('purple', next === 'cloud');
  status.textContent = file ? 'Ready to run' : 'Ready';
  showError();
}

function chooseLanguage(trigger) {
  const options = engine === 'cloud' ? cloudLanguages : [...languages.keys()];
  languageSelect.replaceChildren(new Option('Choose a language', '', true, true));
  languageSelect.options[0].disabled = true;
  for (const code of options) {
    if (languages.has(code)) languageSelect.add(new Option(languages.get(code), code));
  }
  if (options.includes(lastLanguage[engine])) languageSelect.value = lastLanguage[engine];
  element('language-note').textContent = engine === 'cloud'
    ? 'Running cloud OCR sends this image to the OCR server.'
    : 'OCR runs in this browser. The image stays on this device.';
  focusAfterDialog = trigger;
  dialog.returnValue = '';
  dialog.showModal();
}

async function runOCR(language) {
  if (!file) return;
  cancelJob();
  const controller = new AbortController();
  job = controller;
  showError();
  setProcessing(true, 'Starting…');
  status.textContent = 'Recognizing text…';
  const report = message => {
    if (job === controller) progress.textContent = message;
  };
  try {
    const result = engine === 'browser'
      ? await recognizeInBrowser(file, language, { tesseract: globalThis.Tesseract, signal: controller.signal, report })
      : await recognizeInCloud(file, language, {
        endpoint, signal: controller.signal, report, preview: imagePreview.firstElementChild,
      });
    if (job !== controller) return;
    output.value = result;
    status.textContent = result ? 'Text ready' : 'No text found';
  } catch (error) {
    if (job !== controller) return;
    status.textContent = 'OCR failed';
    showError(error.message || 'Text recognition failed. Try again.');
  } finally {
    if (job === controller) {
      job = undefined;
      setProcessing(false);
    }
  }
}

function handleFile(selected) {
  if (!selected) return;
  try {
    validateImage(selected);
  } catch (error) {
    fileInput.value = '';
    showError(error.message);
    return;
  }
  cancelJob();
  file = selected;
  showError();
  replacePreview(file);
  output.value = '';
  updateTextControls();
  upload.hidden = true;
  workspace.hidden = false;
  if (engine === 'browser') {
    resetButton.focus();
    void runOCR(lastLanguage.browser);
  } else {
    status.textContent = 'Ready to run';
    chooseLanguage(runButton);
  }
}

for (const [mode, button] of Object.entries(engineButton)) {
  button.addEventListener('click', () => selectEngine(mode));
}
fileInput.addEventListener('change', () => handleFile(fileInput.files[0]));
uploadZone.addEventListener('dragover', event => {
  event.preventDefault();
  uploadZone.classList.add('drag-over');
});
uploadZone.addEventListener('dragleave', event => {
  if (!uploadZone.contains(event.relatedTarget)) uploadZone.classList.remove('drag-over');
});
uploadZone.addEventListener('drop', event => {
  event.preventDefault();
  uploadZone.classList.remove('drag-over');
  handleFile(event.dataTransfer?.files[0]);
});

dialog.querySelector('form').addEventListener('submit', event => {
  event.preventDefault();
  const language = languageSelect.value;
  if (!language) return;
  lastLanguage[engine] = language;
  dialog.close('run');
  resetButton.focus();
  void runOCR(language);
});
dialog.addEventListener('close', () => {
  if (dialog.returnValue !== 'run') focusAfterDialog?.focus();
});
element('btn-cancel-lang').addEventListener('click', () => dialog.close());
runButton.addEventListener('click', () => chooseLanguage(runButton));
resetButton.addEventListener('click', () => {
  cancelJob();
  file = undefined;
  fileInput.value = '';
  replacePreview();
  output.value = '';
  updateTextControls();
  showError();
  workspace.hidden = true;
  upload.hidden = false;
  status.textContent = 'Ready';
  fileInput.focus();
});

output.addEventListener('input', updateTextControls);
copyButton.addEventListener('click', async () => {
  const selectedFile = file;
  const text = output.value;
  if (!text.trim()) return;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    if (file !== selectedFile || !file || job || output.value !== text) return;
    output.select();
    if (!document.execCommand?.('copy')) {
      status.textContent = 'Copy unavailable. Select and copy the text manually.';
      return;
    }
    copyButton.focus();
  }
  if (file && file === selectedFile && !job && output.value === text) status.textContent = 'Text copied';
});
