const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
const tick = () => new Promise(resolve => setImmediate(resolve));

function background({ settings = {}, storageError, fetchImpl, tabError } = {}) {
  let listener;
  const requests = [];
  const tabs = [];
  const timers = new Map();
  let timerId = 0;
  const chrome = {
    runtime: { id: 'extension-id', onMessage: { addListener(fn) { listener = fn; } } },
    storage: { local: { async get(defaults) {
      if (storageError) throw new Error('storage failed');
      return { ...defaults, ...settings };
    } } },
    tabs: {
      async update(id, properties) {
        tabs.push({ method: 'update', id, ...properties });
        if (tabError) throw new Error('tab failed');
      },
      async create(properties) {
        tabs.push({ method: 'create', ...properties });
        if (tabError) throw new Error('tab failed');
      },
    },
  };
  vm.runInNewContext(source('background.js'), {
    chrome, URL, AbortController,
    setTimeout(fn, delay) { const id = ++timerId; timers.set(id, { fn, delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
    fetch(url, options) {
      requests.push({ url, options });
      return fetchImpl ? fetchImpl(url, options) : Promise.resolve({ ok: true, json: async () => ({ response: 'general asthma treatment' }) });
    },
  }, { filename: 'background.js' });
  const sender = { id: chrome.runtime.id, tab: { id: 42 }, url: 'https://www.google.com/search?q=private' };
  return {
    requests, tabs, timers,
    dispatch(message, from = sender) {
      return new Promise((resolve, reject) => {
        let returned;
        try {
          returned = listener(message, from, response => resolve({ returned, response: plain(response) }));
          if (returned !== true) resolve({ returned });
        } catch (error) { reject(error); }
      });
    },
  };
}

test('background rejects unknown and external messages without side effects', async () => {
  const bg = background();
  for (const [message, sender] of [
    [null, { id: 'extension-id' }],
    [{ type: 'unknown' }, { id: 'extension-id' }],
    [{ type: 'cover-traffic', queries: ['a', 'b'] }, { id: 'other' }],
  ]) {
    assert.deepEqual(await bg.dispatch(message, sender), { returned: false });
  }
  assert.equal(bg.requests.length, 0);
  assert.equal(bg.tabs.length, 0);
});

test('Ollama request is local, sanitized, bounded, and credential/referrer free', async () => {
  const bg = background({ fetchImpl: async () => ({ ok: true, json: async () => ({ response: '  general\n asthma\u0000 treatment  ' }) }) });
  const query = '  My\n asthma\u0000 ' + 'x'.repeat(350);
  const result = await bg.dispatch({ type: 'rewrite-with-ollama', query, model: 'llama3.2:latest' });
  assert.deepEqual(result, { returned: true, response: { ok: true, text: 'general asthma treatment' } });
  assert.equal(bg.requests.length, 1);
  const { url, options } = bg.requests[0];
  assert.equal(url, 'http://localhost:11434/api/generate');
  assert.equal(options.method, 'POST');
  assert.equal(options.headers['Content-Type'], 'application/json');
  assert.equal(options.credentials, 'omit');
  assert.equal(options.referrerPolicy, 'no-referrer');
  assert.equal(options.signal.aborted, false);
  const body = JSON.parse(options.body);
  const cleaned = ('My asthma ' + 'x'.repeat(350)).slice(0, 300);
  assert.ok(body.prompt.endsWith(`Query: ${JSON.stringify(cleaned)}`));
  assert.equal(body.model, 'llama3.2:latest');
  assert.equal(body.stream, false);
  assert.equal(body.options.temperature, 0.2);
  assert.equal(bg.timers.size, 0);
});

test('Ollama validates input and settings before any request', async () => {
  for (const query of ['', ' \u0000\n ', null, 42]) {
    const bg = background();
    assert.equal((await bg.dispatch({ type: 'rewrite-with-ollama', query, model: 'llama3.2' })).response.error, 'A query is required.');
    assert.equal(bg.requests.length, 0);
  }
  for (const model of ['', '../evil', 'cloud', 'model:cloud', 'a b', 'x'.repeat(129), null]) {
    const bg = background();
    assert.equal((await bg.dispatch({ type: 'rewrite-with-ollama', query: 'asthma', model })).response.error, 'Invalid Ollama model name.', String(model));
    assert.equal(bg.requests.length, 0);
  }
  for (const [config, error] of [
    [{ settings: { enabled: false } }, 'Protection is disabled.'],
    [{ settings: { enabled: 'true' } }, 'Protection is disabled.'],
    [{ storageError: true }, 'Could not read privacy settings.'],
  ]) {
    const bg = background(config);
    assert.equal((await bg.dispatch({ type: 'rewrite-with-ollama', query: 'asthma', model: 'llama3.2' })).response.error, error);
    assert.equal(bg.requests.length, 0);
  }
});

test('tagged cloud model names are rejected', async () => {
  const bg = background();
  const result = await bg.dispatch({ type: 'rewrite-with-ollama', query: 'asthma', model: 'org/cloud:latest' });
  assert.equal(result.response.error, 'Invalid Ollama model name.');
  assert.equal(bg.requests.length, 0);
});

test('Ollama handles HTTP, empty response, network and timeout failures', async () => {
  for (const [fetchImpl, error] of [
    [async () => ({ ok: false }), 'Ollama could not complete the rewrite.'],
    [async () => ({ ok: true, json: async () => ({ response: ' \n' }) }), 'Ollama returned an empty rewrite.'],
    [async () => { throw new Error('offline'); }, 'Could not reach local Ollama.'],
    [async () => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }); }, 'Ollama request timed out.'],
  ]) {
    const bg = background({ fetchImpl });
    assert.deepEqual((await bg.dispatch({ type: 'rewrite-with-ollama', query: 'asthma', model: 'llama3.2' })).response, { ok: false, error });
    assert.equal(bg.timers.size, 0);
  }
  const bg = background({ fetchImpl: (url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  }) });
  const pending = bg.dispatch({ type: 'rewrite-with-ollama', query: 'asthma', model: 'llama3.2' });
  await tick();
  const timer = [...bg.timers.values()][0];
  assert.equal(timer.delay, 30000);
  timer.fn();
  assert.equal((await pending).response.error, 'Ollama request timed out.');
  assert.equal(bg.timers.size, 0);
});

test('cover traffic requires explicit opt-in and sends only sanitized queries without credentials or referrer', async () => {
  for (const settings of [{}, { coverTraffic: true, enabled: false }, { coverTraffic: 'true' }]) {
    const bg = background({ settings });
    assert.equal((await bg.dispatch({ type: 'cover-traffic', queries: ['one', 'two'] })).response.error, 'Cover traffic is not enabled.');
    assert.equal(bg.requests.length, 0);
  }
  const bg = background({ settings: { enabled: true, coverTraffic: true } });
  assert.deepEqual((await bg.dispatch({ type: 'cover-traffic', queries: ['  one\nquery ', 'two & three'] })).response, { ok: true });
  assert.equal(bg.requests.length, 2);
  assert.deepEqual(bg.requests.map(({ url }) => new URL(url).searchParams.get('q')), ['one query', 'two & three']);
  for (const { url, options } of bg.requests) {
    assert.equal(new URL(url).origin + new URL(url).pathname, 'https://search.brave.com/search');
    assert.equal(options.mode, 'no-cors');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.referrerPolicy, 'no-referrer');
  }
  assert.equal(bg.timers.size, 0);
});

test('cover traffic validates count and values, and reports failures', async () => {
  for (const queries of [null, [], ['one'], Array(6).fill('x')]) {
    const bg = background({ settings: { coverTraffic: true } });
    assert.equal((await bg.dispatch({ type: 'cover-traffic', queries })).response.error, 'Provide between 2 and 5 cover queries.');
    assert.equal(bg.requests.length, 0);
  }
  for (const queries of [['one', ' \u0000'], ['one', 42], ['one', , 'three']]) {
    const bg = background({ settings: { coverTraffic: true } });
    assert.equal((await bg.dispatch({ type: 'cover-traffic', queries })).response.error, 'Cover queries must be nonempty strings.');
    assert.equal(bg.requests.length, 0);
  }
  for (const [config, error] of [
    [{ storageError: true }, 'Could not read privacy settings.'],
    [{ fetchImpl: async () => { throw new Error('offline'); } }, 'Could not send cover traffic.'],
    [{ fetchImpl: async () => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }); } }, 'Cover traffic timed out.'],
  ]) {
    const bg = background({ settings: { coverTraffic: true }, ...config });
    assert.equal((await bg.dispatch({ type: 'cover-traffic', queries: ['one', 'two'] })).response.error, error);
    assert.equal(bg.timers.size, 0);
  }
});

test('navigation updates the sender tab or opens Brave with the query visible in the tab URL', async () => {
  const bg = background();
  const url = 'https://www.google.com/search?q=private+health+query';
  assert.deepEqual((await bg.dispatch({ type: 'navigate-search', url, brave: false })).response, { ok: true });
  assert.deepEqual(bg.tabs[0], { method: 'update', id: 42, url });
  const brave = 'https://search.brave.com/search?q=private+health+query';
  assert.deepEqual((await bg.dispatch({ type: 'navigate-search', url: brave, brave: true })).response, { ok: true });
  assert.deepEqual(bg.tabs[1], { method: 'create', url: brave });
  // The tabs API call has no referrer policy; this harness cannot establish the browser's actual Referer header.
});

test('navigation checks sender, destinations, canonical aliases, and tab failures', async () => {
  const bg = background();
  for (const sender of [{ id: 'extension-id' }, { id: 'extension-id', tab: { id: '42' }, url: 'https://google.com' }]) {
    assert.equal((await bg.dispatch({ type: 'navigate-search', url: 'https://google.com/search' }, sender)).response.error, 'Search tab unavailable.');
  }
  for (const url of ['https://evil.example/search', 'javascript:alert(1)', 'https://search.brave.com/not-search']) {
    assert.equal((await bg.dispatch({ type: 'navigate-search', url, brave: url.includes('brave') })).response.error, 'Invalid search destination.');
  }
  assert.equal((await bg.dispatch({ type: 'navigate-search', url: 'not a url' })).response.error, 'Could not open the search.');
  for (const [from, to, path] of [
    ['bing.com', 'www.bing.com', '/search'], ['www.duckduckgo.com', 'duckduckgo.com', '/'],
    ['ecosia.org', 'www.ecosia.org', '/search'], ['startpage.com', 'www.startpage.com', '/sp/search'],
  ]) {
    const sender = { id: 'extension-id', tab: { id: 1 }, url: `https://${from}/` };
    assert.equal((await bg.dispatch({ type: 'navigate-search', url: `https://${to}${path}?q=test` }, sender)).response.ok, true);
  }
  assert.equal((await background({ tabError: true }).dispatch({ type: 'navigate-search', url: 'https://www.google.com/search' })).response.error, 'Could not open the search.');
});

test('navigation rejects HTTP downgrade, credentials, ports and arbitrary paths', async () => {
  const bg = background();
  for (const url of ['http://www.google.com/search?q=health', 'https://user:password@www.google.com/search?q=health', 'https://www.google.com:8080/search?q=health', 'https://www.google.com/arbitrary?q=health']) {
    assert.equal((await bg.dispatch({ type: 'navigate-search', url })).response.error, 'Invalid search destination.');
  }
  assert.equal(bg.tabs.length, 0);
});

function content({ settings = {}, settingsPromise, sendMessage } = {}) {
  const listeners = {};
  const messages = [];
  const hosts = [];
  let onChanged;
  class Element {
    constructor({ name = '', value = '', type = 'text', disabled = false, visible = true } = {}) {
      Object.assign(this, { name, value, type, disabled, visible, isConnected: true });
      this.handlers = {};
    }
    matches() { return ['q', 'p', 'query', 'text'].includes(this.name); }
    getClientRects() { return this.visible ? [{}] : []; }
    closest() { return this.button || null; }
    addEventListener(type, fn) { this.handlers[type] = fn; }
    focus() { document.activeElement = this; }
    remove() { this.removed = true; }
    attachShadow() {
      const nodes = Object.fromEntries(['textarea', '.feedback', '.ollama', '.close', '.primary', '.brave', '.original'].map(key => [key, new Element()]));
      const shadow = { nodes, append() {}, querySelector: key => nodes[key], querySelectorAll: () => Object.values(nodes), addEventListener() {} };
      this.shadow = shadow;
      return shadow;
    }
  }
  class HTMLFormElement extends Element { constructor(elements) { super(); this.elements = elements; } }
  class HTMLButtonElement extends Element { constructor(form, type = 'submit') { super({ type }); this.form = form; } }
  const document = {
    activeElement: null,
    addEventListener(type, fn, capture) { assert.equal(capture, true); listeners[type] = fn; },
    removeEventListener(type, fn, capture) { assert.equal(capture, true); if (listeners[type] === fn) delete listeners[type]; },
    createElement() { return new Element(); },
    documentElement: { append(host) { hosts.push(host); } },
  };
  const chrome = {
    storage: {
      local: { get: defaults => settingsPromise || Promise.resolve({ ...defaults, ...settings }) },
      onChanged: { addListener(fn) { onChanged = fn; } },
    },
    runtime: {
      getURL: file => `chrome-extension://extension-id/${file}`,
      sendMessage(message) { messages.push(plain(message)); return sendMessage ? sendMessage(message) : Promise.resolve({ ok: true }); },
    },
  };
  const context = vm.createContext({ document, chrome, Element, HTMLFormElement, HTMLButtonElement, URL, location: new URL('https://www.google.com/search?q=old') });
  for (const file of ['detector.js', 'rewriter.js', 'content.js']) vm.runInContext(source(file), context, { filename: file });
  function dispatch(type, target, options = {}) {
    const event = { type, target, isTrusted: true, key: 'Enter', preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; }, ...options };
    listeners[type](event);
    return event;
  }
  return { Element, HTMLFormElement, HTMLButtonElement, document, hosts, messages, dispatch, change: (...args) => onChanged(...args) };
}

test('content intercepts only trusted unmodified health-search Enter and uses the real rewriter', async () => {
  const page = content();
  await tick();
  const field = new page.Element({ name: 'q', value: 'I have asthma' });
  for (const options of [{ isTrusted: false }, { key: 'a' }, { isComposing: true }, { shiftKey: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
    assert.equal(page.dispatch('keydown', field, options).prevented, undefined);
  }
  assert.equal(page.dispatch('keydown', new page.Element({ name: 'other', value: 'asthma' })).prevented, undefined);
  assert.equal(page.dispatch('keydown', new page.Element({ name: 'q', value: 'apple pie' })).prevented, undefined);
  const event = page.dispatch('keydown', field);
  assert.equal(event.prevented, true);
  assert.equal(event.stopped, true);
  await tick();
  assert.equal(page.hosts.length, 1);
  assert.equal(page.hosts[0].shadow.nodes.textarea.value, 'a person has asthma');
  page.hosts[0].shadow.nodes['.primary'].handlers.click();
  await tick();
  assert.deepEqual(page.messages, [{ type: 'navigate-search', url: 'https://www.google.com/search?q=a+person+has+asthma', brave: false }]);
  assert.equal(page.hosts[0].removed, true);
});

test('content sends Ollama only on request, then navigates the edited result through background', async () => {
  const bg = background();
  const page = content({ sendMessage: async message => (await bg.dispatch(message)).response });
  await tick();
  const field = new page.Element({ name: 'q', value: 'I have asthma' });
  page.dispatch('keydown', field);
  await tick();
  const nodes = page.hosts[0].shadow.nodes;
  assert.equal(bg.requests.length, 0);
  await nodes['.ollama'].handlers.click();
  assert.deepEqual(page.messages[0], { type: 'rewrite-with-ollama', query: 'a person has asthma', model: 'llama3.2' });
  assert.equal(nodes.textarea.value, 'general asthma treatment');
  nodes['.brave'].handlers.click();
  await tick();
  assert.deepEqual(bg.tabs, [{ method: 'create', url: 'https://search.brave.com/search?q=general+asthma+treatment' }]);
  assert.equal(bg.requests.length, 1);
  assert.equal(page.hosts[0].removed, true);
});

test('content sends cover traffic only for an opted-in rewritten search, never for original search', async () => {
  for (const [settings, action, expectedCover] of [
    [{}, '.primary', false],
    [{ coverTraffic: true }, '.primary', true],
    [{ coverTraffic: true }, '.original', false],
  ]) {
    const bg = background({ settings });
    const page = content({ settings, sendMessage: async message => (await bg.dispatch(message)).response });
    await tick();
    page.dispatch('keydown', new page.Element({ name: 'q', value: 'I have asthma' }));
    await tick();
    assert.equal(bg.requests.length, 0);
    page.hosts[0].shadow.nodes[action].handlers.click();
    await tick();
    assert.equal(page.messages.some(message => message.type === 'cover-traffic'), expectedCover);
    assert.equal(bg.requests.length >= 2, expectedCover);
    assert.equal(bg.tabs.length, 1);
    assert.equal(new URL(bg.tabs[0].url).searchParams.get('q'), action === '.original' ? 'I have asthma' : 'a person has asthma');
  }
});

test('disabled protection leaves trusted search events alone and reacts to setting changes', async () => {
  const page = content({ settings: { enabled: false } });
  await tick();
  const field = new page.Element({ name: 'q', value: 'asthma' });
  assert.equal(page.dispatch('keydown', field).prevented, undefined);
  page.change({ enabled: { newValue: true } }, 'sync');
  assert.equal(page.dispatch('keydown', field).prevented, undefined);
  page.change({ enabled: { newValue: true } }, 'local');
  assert.equal(page.dispatch('keydown', field).prevented, true);
  await tick();
  assert.equal(page.hosts.length, 1);
});

test('pausing protection while the dialog is open disables optional traffic', async () => {
  const page = content({ settings: { coverTraffic: true, noiseProbability: 0.4 } });
  await tick();
  page.dispatch('keydown', new page.Element({ name: 'q', value: 'I have asthma' }));
  await tick();
  page.change({ enabled: { newValue: false } }, 'local');
  page.hosts[0].shadow.nodes['.primary'].handlers.click();
  await tick();
  assert.deepEqual(page.messages, [{ type: 'navigate-search', url: 'https://www.google.com/search?q=a+person+has+asthma', brave: false }]);
});

test('form submission and submit-button clicks choose the active eligible field or first visible field', async () => {
  for (const type of ['submit', 'click']) {
    const page = content();
    await tick();
    const disabled = new page.Element({ name: 'q', value: 'diabetes', disabled: true });
    const hidden = new page.Element({ name: 'q', value: 'diabetes', type: 'hidden' });
    const invisible = new page.Element({ name: 'q', value: 'diabetes', visible: false });
    const visible = new page.Element({ name: 'p', value: 'asthma' });
    const active = new page.Element({ name: 'query', value: 'I have a headache', visible: false });
    const form = new page.HTMLFormElement([disabled, hidden, invisible, visible, active]);
    const button = new page.HTMLButtonElement(form);
    const target = type === 'submit' ? form : Object.assign(new page.Element(), { button });
    page.document.activeElement = active;
    assert.equal(page.dispatch(type, target).prevented, true);
    await tick();
    assert.equal(page.hosts[0].shadow.nodes.textarea.value, 'a person has a headache');
    page.hosts[0].shadow.nodes['.close'].handlers.click();
    page.document.activeElement = null;
    assert.equal(page.dispatch(type, target).prevented, true);
    await tick();
    assert.equal(page.hosts[1].shadow.nodes.textarea.value, 'asthma');
  }
  const page = content();
  await tick();
  const form = new page.HTMLFormElement([new page.Element({ name: 'q', value: 'asthma', disabled: true }), new page.Element({ name: 'q', value: 'asthma', type: 'hidden' })]);
  assert.equal(page.dispatch('submit', form).prevented, undefined);
  assert.equal(page.dispatch('click', Object.assign(new page.Element(), { button: new page.HTMLButtonElement(form, 'button') })).prevented, undefined);
});

test('settings loading race respects newer changes and navigates original if protection resolves disabled', async () => {
  let resolveSettings;
  const settingsPromise = new Promise(resolve => { resolveSettings = resolve; });
  const page = content({ settingsPromise });
  const field = new page.Element({ name: 'q', value: 'I have asthma' });
  assert.equal(page.dispatch('keydown', field).prevented, true);
  page.change({ enabled: { newValue: false } }, 'local');
  resolveSettings({ enabled: true, coverTraffic: false, noiseProbability: 0, ollamaModel: 'llama3.2' });
  await tick();
  assert.equal(page.hosts.length, 0);
  assert.deepEqual(page.messages, [{ type: 'navigate-search', url: 'https://www.google.com/search?q=I+have+asthma', brave: false }]);
  assert.equal(page.dispatch('keydown', field).prevented, undefined);
});
