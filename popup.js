const defaults = {
  enabled: true,
  coverTraffic: false,
  noiseProbability: 0,
  ollamaModel: 'llama3.2'
};

const enabled = document.getElementById('enabled');
const coverTraffic = document.getElementById('cover-traffic');
const noiseProbability = document.getElementById('noise-probability');
const noiseValue = document.getElementById('noise-value');
const ollamaModel = document.getElementById('ollama-model');
const enabledStatus = document.getElementById('enabled-status');
const protectionSummary = document.getElementById('protection-summary');
const saveStatus = document.getElementById('save-status');
const footer = saveStatus.parentElement;
const controls = [enabled, coverTraffic, noiseProbability, ollamaModel];
const modelPattern = /^[a-zA-Z0-9][a-zA-Z0-9._/-]*(?::[a-zA-Z0-9][a-zA-Z0-9._-]*)?$/;
const cloudModelPattern = /(?:^|[:/.-])cloud(?:$|[:._/-])/i;
let saveQueue = Promise.resolve();
let statusRevision = 0;
let saveFailed = false;

function showStatus(message, isError = false) {
  saveStatus.textContent = message;
  footer.classList.toggle('error', isError);
}

function updateEnabledStatus() {
  enabledStatus.textContent = enabled.checked ? 'Review on' : 'Review off';
  enabledStatus.classList.toggle('active', enabled.checked);
  protectionSummary.textContent = enabled.checked
    ? 'Review prompts are on for detected health searches on supported pages.'
    : 'Review prompts are off. Private search can still manually rewrite queries.';
}

function saveSetting(key, value) {
  const revision = ++statusRevision;
  showStatus('Saving...');
  saveQueue = saveQueue.catch(() => {}).then(() => chrome.storage.local.set({ [key]: value }));
  saveQueue.then(
    () => {
      if (revision === statusRevision) showStatus(saveFailed ? 'Some changes could not be saved. Reopen to check.' : 'Settings saved on this device.', saveFailed);
    },
    () => {
      saveFailed = true;
      if (revision === statusRevision) showStatus('Could not save settings. Try again.', true);
    }
  );
}

enabled.addEventListener('change', () => {
  updateEnabledStatus();
  saveSetting('enabled', enabled.checked);
});
coverTraffic.addEventListener('change', () => saveSetting('coverTraffic', coverTraffic.checked));
noiseProbability.addEventListener('input', () => {
  noiseValue.textContent = `${noiseProbability.value}%`;
});
noiseProbability.addEventListener('change', () => saveSetting('noiseProbability', Number(noiseProbability.value) / 100));
ollamaModel.addEventListener('change', () => {
  const model = ollamaModel.value.trim();
  if (model.length > 128 || !modelPattern.test(model) || cloudModelPattern.test(model)) {
    statusRevision++;
    ollamaModel.setAttribute('aria-invalid', 'true');
    showStatus('Enter a valid local Ollama model name.', true);
    return;
  }
  ollamaModel.removeAttribute('aria-invalid');
  ollamaModel.value = model;
  saveSetting('ollamaModel', model);
});

chrome.storage.local.get(defaults).then(settings => {
  enabled.checked = settings.enabled === true;
  coverTraffic.checked = settings.coverTraffic === true;
  const probability = typeof settings.noiseProbability === 'number' && Number.isFinite(settings.noiseProbability)
    ? Math.max(0, Math.min(0.4, settings.noiseProbability)) : 0;
  noiseProbability.value = String(Math.round(probability * 100));
  noiseValue.textContent = `${noiseProbability.value}%`;
  ollamaModel.value = typeof settings.ollamaModel === 'string' && settings.ollamaModel.length <= 128 && modelPattern.test(settings.ollamaModel) && !cloudModelPattern.test(settings.ollamaModel)
    ? settings.ollamaModel : defaults.ollamaModel;
  updateEnabledStatus();
  controls.forEach(control => { control.disabled = false; });
  showStatus('Settings stored on this device.');
}).catch(() => {
  enabledStatus.textContent = 'Unavailable';
  protectionSummary.textContent = 'Settings could not be loaded. The current review state is unknown.';
  showStatus('Could not load settings.', true);
});
