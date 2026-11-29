(() => {
  const defaults = { enabled: true, coverTraffic: false, noiseProbability: 0, ollamaModel: 'llama3.2' };
  let settings = { ...defaults };
  let dialogOpen = false;
  const searchField = 'input[name="q"], textarea[name="q"], input[name="p"], input[name="query"], input[name="text"]';
  const syntheticQueries = [
    'how to grow basil indoors', 'history of paper making', 'beginner watercolor techniques',
    'how do tides work', 'best way to clean a cast iron pan', 'constellations in the night sky',
    'how to repair a bicycle tire', 'traditional bread baking methods', 'how to identify oak trees',
    'how are bridges built', 'guide to bird watching', 'history of the printing press'
  ];

  const changedDuringLoad = new Set();
  let loading = true;
  const settingsReady = chrome.storage.local.get(defaults).then(value => {
    for (const key of Object.keys(defaults)) {
      if (!changedDuringLoad.has(key)) settings[key] = value[key];
    }
  }).catch(() => {}).finally(() => { loading = false; });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const key of Object.keys(defaults)) {
      if (changes[key]) {
        if (loading) changedDuringLoad.add(key);
        settings[key] = changes[key].newValue ?? defaults[key];
      }
    }
  });

  function formField(form) {
    const fields = Array.from(form.elements).filter(field =>
      field instanceof Element && field.matches(searchField) && !field.disabled && field.type !== 'hidden'
    );
    return fields.find(field => field === document.activeElement) || fields.find(field => field.getClientRects().length) || null;
  }

  function fieldFor(event) {
    const target = event.target;
    if (!(target instanceof Element)) return null;
    if (event.type === 'keydown') {
      if (event.key !== 'Enter' || event.isComposing || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return null;
      return target.matches(searchField) ? target : null;
    }
    if (event.type === 'submit') return target instanceof HTMLFormElement ? formField(target) : null;
    const button = target.closest('button, input[type="submit"], input[type="image"]');
    if (!button || (button instanceof HTMLButtonElement && button.type !== 'submit')) return null;
    return button.form ? formField(button.form) : null;
  }

  function destination(query, brave) {
    const host = location.hostname;
    let url;
    let param = 'q';
    if (brave) url = new URL('https://search.brave.com/search');
    else if (/(^|\.)google\./.test(host)) url = new URL('/search', `https://${host}`);
    else if (/(^|\.)bing\.com$/.test(host)) url = new URL('https://www.bing.com/search');
    else if (/(^|\.)duckduckgo\.com$/.test(host)) url = new URL('https://duckduckgo.com/');
    else if (/(^|\.)yahoo\.com$/.test(host)) { url = new URL('https://search.yahoo.com/search'); param = 'p'; }
    else if (/(^|\.)ecosia\.org$/.test(host)) url = new URL('https://www.ecosia.org/search');
    else { url = new URL('https://www.startpage.com/sp/search'); param = 'query'; }
    url.searchParams.set(param, query);
    return url.href;
  }

  function sampleQueries(count) {
    const pool = syntheticQueries.slice();
    const result = [];
    while (result.length < count) {
      const index = Math.floor(Math.random() * pool.length);
      result.push(pool.splice(index, 1)[0]);
    }
    return result;
  }

  function navigate(query, brave) {
    return chrome.runtime.sendMessage({ type: 'navigate-search', url: destination(query, brave), brave });
  }

  function showDialog(original, input) {
    dialogOpen = true;
    const host = document.createElement('div');
    const shadow = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('link');
    style.rel = 'stylesheet';
    style.href = chrome.runtime.getURL('modal.css');
    shadow.append(style);
    const root = document.createElement('div');
    root.innerHTML = `
      <div class="backdrop">
        <section class="dialog" role="dialog" aria-modal="true" aria-labelledby="guardian-title" aria-describedby="guardian-description">
          <div class="topline"><span class="brand"><span class="mark">+</span> HEALTH QUERY GUARDIAN</span><button class="close" type="button" aria-label="Cancel and close">&times;</button></div>
          <div class="intro"><span class="eyebrow"><span class="dot"></span> A MOMENT FOR YOUR PRIVACY</span>
            <h1 id="guardian-title">Your health is personal.<br><em>Your search can be, too.</em></h1>
            <p id="guardian-description">Search engines may link health searches to you. Review this suggested rewrite before sending it.</p>
          </div>
          <div class="editor"><div class="editor-heading"><label for="query">YOUR SEARCH, GENERALIZED</label><span>EDITABLE</span></div>
            <textarea id="query" rows="3" spellcheck="false"></textarea>
            <p>Check for names, locations, dates, and specific health details. Automatic rewrites can miss things.</p>
          </div>
          <div class="actions"><button class="primary" type="button">Search this instead <span aria-hidden="true">&rarr;</span></button><button class="brave" type="button">Search with Brave <span aria-hidden="true">&nearr;</span></button></div>
          <button class="ollama" type="button"><span aria-hidden="true">&#10022;</span> Improve with local Ollama</button>
          <p class="feedback" role="status" aria-live="polite"></p>
          <div class="bottom"><span>Processed locally. Review before sharing.</span><button class="original" type="button">Search original anyway</button></div>
          <p class="fineprint">Search suggestions may already have been sent. Your IP, browser history, and the query you submit may still identify you.</p>
        </section>
      </div>`;
    shadow.append(root);
    document.documentElement.append(host);
    const textarea = shadow.querySelector('textarea');
    const feedback = shadow.querySelector('.feedback');
    const ollama = shadow.querySelector('.ollama');
    textarea.value = HealthRewriter.rewrite(original);
    style.addEventListener('load', () => {
      if (host.isConnected && !shadow.activeElement) textarea.focus();
    }, { once: true });

    function keepFocus(event) {
      if (event.target !== host && host.isConnected) textarea.focus();
    }
    document.addEventListener('focusin', keepFocus, true);

    function close() {
      document.removeEventListener('focusin', keepFocus, true);
      host.remove();
      dialogOpen = false;
      if (input.isConnected) input.focus();
    }
    async function submit(brave, useOriginal) {
      let query = useOriginal ? original : textarea.value.trim();
      if (!query) { feedback.textContent = 'Enter a search query first.'; textarea.focus(); return; }
      if (!useOriginal && settings.enabled === true) {
        const probability = Number(settings.noiseProbability);
        if (Number.isFinite(probability) && Math.random() < Math.max(0, Math.min(0.4, probability))) {
          query = sampleQueries(1)[0];
        }
        if (settings.coverTraffic === true) {
          chrome.runtime.sendMessage({ type: 'cover-traffic', queries: sampleQueries(2 + Math.floor(Math.random() * 4)) }).catch(() => {});
        }
      }
      try {
        const result = await navigate(query, brave);
        if (result?.ok) close();
        else feedback.textContent = result?.error || 'Could not open the search.';
      } catch { feedback.textContent = 'Could not open the search.'; }
    }
    shadow.querySelector('.close').addEventListener('click', close);
    shadow.querySelector('.primary').addEventListener('click', () => submit(false, false));
    shadow.querySelector('.brave').addEventListener('click', () => submit(true, false));
    shadow.querySelector('.original').addEventListener('click', () => submit(false, true));
    ollama.addEventListener('click', async () => {
      const query = textarea.value.trim();
      if (!query) { feedback.textContent = 'Enter a search query first.'; return; }
      ollama.disabled = true;
      feedback.textContent = 'Sending the edited query to local Ollama...';
      try {
        const response = await chrome.runtime.sendMessage({ type: 'rewrite-with-ollama', query, model: settings.ollamaModel });
        if (response?.ok && textarea.value.trim() !== query) feedback.textContent = 'Your edits changed while Ollama was working. The result was not applied.';
        else if (response?.ok) { textarea.value = response.text; feedback.textContent = 'Review the result carefully before searching.'; }
        else feedback.textContent = response?.error || 'Could not rewrite with Ollama.';
      } catch { feedback.textContent = 'Could not reach the extension service.'; }
      ollama.disabled = false;
    });
    shadow.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); close(); }
      if (event.key === 'Tab') {
        const focusable = [...shadow.querySelectorAll('button:not(:disabled), textarea')];
        const index = focusable.indexOf(shadow.activeElement);
        if (event.shiftKey && index === 0) { event.preventDefault(); focusable[focusable.length - 1].focus(); }
        else if (!event.shiftKey && index === focusable.length - 1) { event.preventDefault(); focusable[0].focus(); }
      }
    });
    textarea.focus();
  }

  function intercept(event) {
    if ((!loading && settings.enabled !== true) || !event.isTrusted) return;
    const input = fieldFor(event);
    if (!input || !HealthDetector.detect(input.value)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (dialogOpen) return;
    const query = input.value;
    dialogOpen = true;
    settingsReady.then(() => {
      if (settings.enabled === true) showDialog(query, input);
      else navigate(query, false).catch(() => {}).finally(() => { dialogOpen = false; });
    });
  }
  for (const type of ['keydown', 'click', 'submit']) document.addEventListener(type, intercept, true);
})();
