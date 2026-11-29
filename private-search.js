(() => {
  const defaults = { enabled: true, coverTraffic: false, noiseProbability: 0, ollamaModel: 'llama3.2' };
  const providers = {
    google: ['https://www.google.com/search', 'q'],
    bing: ['https://www.bing.com/search', 'q'],
    duckduckgo: ['https://duckduckgo.com/', 'q'],
    yahoo: ['https://search.yahoo.com/search', 'p'],
    ecosia: ['https://www.ecosia.org/search', 'q'],
    startpage: ['https://www.startpage.com/sp/search', 'query'],
    brave: ['https://search.brave.com/search', 'q']
  };
  const syntheticQueries = [
    'how to grow basil indoors', 'history of paper making', 'beginner watercolor techniques',
    'how do tides work', 'best way to clean a cast iron pan', 'constellations in the night sky',
    'how to repair a bicycle tire', 'traditional bread baking methods', 'how to identify oak trees',
    'how are bridges built', 'guide to bird watching', 'history of the printing press'
  ];
  const original = document.getElementById('original-query');
  const safer = document.getElementById('safer-query');
  const provider = document.getElementById('provider');
  const ollama = document.getElementById('ollama');
  const searchSafer = document.getElementById('search-safer');
  const feedback = document.getElementById('feedback');
  const settingsStatus = document.getElementById('settings-status');
  let settings = { ...defaults };
  let settingsReady = false;
  let loading = true;
  let ollamaPending = false;
  let revision = 0;
  const changedDuringLoad = new Set();

  function probability() {
    const value = settings.noiseProbability;
    return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(0.4, value)) : 0;
  }

  function updateSettings() {
    searchSafer.disabled = !settingsReady;
    ollama.disabled = !settingsReady || settings.enabled !== true || ollamaPending;
    settingsStatus.classList.toggle('warning', settingsReady && settings.enabled === true && (settings.coverTraffic === true || probability() > 0));
    if (!settingsReady) return;
    if (settings.enabled !== true) {
      settingsStatus.textContent = 'Protection is paused in settings. Manual rewriting still works here; Ollama, cover traffic, and synthetic replacement are off.';
      return;
    }
    const notices = [];
    if (settings.coverTraffic === true) notices.push('Cover traffic is on: safer searches also send 2 to 5 synthetic searches to Brave.');
    if (probability() > 0) notices.push(`Synthetic replacement is on: there is a ${Math.round(probability() * 100)}% chance the safer search is replaced with an unrelated query.`);
    settingsStatus.textContent = notices.length ? notices.join(' ') + ' These options do not guarantee anonymity. Original searches are unaffected.' : 'Cover traffic and synthetic replacement are off.';
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const key of Object.keys(defaults)) {
      if (changes[key]) {
        if (loading) changedDuringLoad.add(key);
        settings[key] = changes[key].newValue ?? defaults[key];
      }
    }
    updateSettings();
  });
  chrome.storage.local.get(defaults).then(value => {
    for (const key of Object.keys(defaults)) {
      if (!changedDuringLoad.has(key)) settings[key] = value[key];
    }
    settingsReady = true;
    updateSettings();
  }).catch(() => {
    settingsStatus.textContent = 'Could not load privacy settings. Safer search and Ollama are unavailable; reopen this page to try again.';
  }).finally(() => { loading = false; });

  function sampleQueries(count) {
    const pool = syntheticQueries.slice();
    const result = [];
    while (result.length < count) result.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
    return result;
  }

  function submit(useOriginal) {
    if (!useOriginal && !settingsReady) return;
    let query = (useOriginal ? original.value : safer.value).trim();
    if (!query) {
      feedback.textContent = useOriginal ? 'Enter an original query first.' : 'Enter a query to search.';
      (useOriginal ? original : safer).focus();
      return;
    }
    if (!Object.hasOwn(providers, provider.value)) {
      feedback.textContent = 'Choose a search provider first.';
      provider.focus();
      return;
    }
    if (useOriginal && !window.confirm('Search the original query? It may contain personal details and will be sent to the selected provider.')) return;

    if (!useOriginal && settings.enabled === true && Math.random() < probability()) query = sampleQueries(1)[0];
    const [base, parameter] = providers[provider.value];
    const url = new URL(base);
    url.searchParams.set(parameter, query);
    const link = document.createElement('a');
    link.href = url.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.referrerPolicy = 'no-referrer';
    document.body.append(link);
    link.click();
    link.remove();
    feedback.textContent = 'Search opened in a new tab.';

    if (!useOriginal && settings.enabled === true && settings.coverTraffic === true) {
      const requestRevision = revision;
      chrome.runtime.sendMessage({ type: 'cover-traffic', queries: sampleQueries(2 + Math.floor(Math.random() * 4)) }).then(response => {
        if (revision === requestRevision && !response?.ok) feedback.textContent = response?.error || 'Could not send cover traffic.';
      }).catch(() => {
        if (revision === requestRevision) feedback.textContent = 'Could not send cover traffic.';
      });
    }
  }

  original.addEventListener('input', () => {
    revision++;
    safer.value = HealthRewriter.rewrite(original.value);
    feedback.textContent = '';
  });
  safer.addEventListener('input', () => { revision++; feedback.textContent = ''; });
  searchSafer.addEventListener('click', () => submit(false));
  document.getElementById('search-original').addEventListener('click', () => submit(true));
  document.getElementById('cancel').addEventListener('click', () => {
    revision++;
    original.value = '';
    safer.value = '';
    provider.value = '';
    feedback.textContent = 'Search cleared.';
    original.focus();
  });
  ollama.addEventListener('click', async () => {
    if (!settingsReady || settings.enabled !== true || ollamaPending) return;
    const query = safer.value.trim();
    if (!query) { feedback.textContent = 'Enter a query to rewrite first.'; safer.focus(); return; }
    const requestRevision = revision;
    ollamaPending = true;
    updateSettings();
    feedback.textContent = 'Sending the edited query to local Ollama...';
    try {
      const response = await chrome.runtime.sendMessage({ type: 'rewrite-with-ollama', query, model: settings.ollamaModel });
      if (revision !== requestRevision) return;
      if (response?.ok && typeof response.text === 'string') {
        safer.value = response.text;
        revision++;
        feedback.textContent = 'Review the result carefully before searching.';
      } else feedback.textContent = response?.error || 'Could not rewrite with Ollama.';
    } catch {
      if (revision === requestRevision) feedback.textContent = 'Could not reach the extension service.';
    } finally {
      ollamaPending = false;
      updateSettings();
    }
  });
})();
