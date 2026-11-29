const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const source = file => fs.readFileSync(path.join(root, file), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
const plain = value => JSON.parse(JSON.stringify(value));

function page({ settings = {}, settingsPromise, sendMessage, random = () => 0.5, confirm = () => true } = {}) {
  const ids = ['original-query', 'safer-query', 'provider', 'ollama', 'search-safer', 'search-original', 'cancel', 'feedback', 'settings-status'];
  const messages = [];
  const links = [];
  let onChanged;
  class Element {
    constructor() { this.value = ''; this.textContent = ''; this.disabled = false; this.handlers = {}; this.classList = { toggle() {} }; }
    addEventListener(type, fn) { this.handlers[type] = fn; }
    focus() { document.activeElement = this; }
    click() { if (!this.disabled && this.handlers.click) return this.handlers.click(); }
    remove() { this.removed = true; }
  }
  const nodes = Object.fromEntries(ids.map(id => [id, new Element()]));
  nodes.ollama.disabled = true;
  nodes['search-safer'].disabled = true;
  const document = {
    getElementById: id => nodes[id],
    createElement(tag) {
      assert.equal(tag, 'a');
      const link = new Element();
      link.click = () => links.push({ href: link.href, rel: link.rel, target: link.target, referrerPolicy: link.referrerPolicy, link });
      return link;
    },
    body: { append() {} }
  };
  const chrome = {
    storage: { local: { get: defaults => settingsPromise || Promise.resolve({ ...defaults, ...settings }) }, onChanged: { addListener(fn) { onChanged = fn; } } },
    runtime: { sendMessage(message) { messages.push(plain(message)); return sendMessage ? sendMessage(message) : Promise.resolve({ ok: true }); } }
  };
  const math = Object.create(Math);
  math.random = random;
  const context = vm.createContext({ document, chrome, window: { confirm }, URL, Math: math });
  for (const file of ['detector.js', 'rewriter.js', 'private-search.js']) vm.runInContext(source(file), context, { filename: file });
  return {
    nodes, messages, links, document,
    input(id, value) { nodes[id].value = value; nodes[id].handlers.input(); },
    click(id) { return nodes[id].click(); },
    change(changes, area = 'local') { onChanged(changes, area); }
  };
}

test('page disables browser assistance, loads local scripts in order, and has no prebuilt query links', () => {
  const html = source('private-search.html');
  for (const id of ['original-query', 'safer-query']) {
    const tag = html.match(new RegExp(`<textarea id="${id}"[^>]*>`))[0];
    for (const attr of ['spellcheck="false"', 'autocapitalize="off"', 'autocomplete="off"', 'autocorrect="off"']) assert.ok(tag.includes(attr));
  }
  assert.ok(html.indexOf('src="detector.js"') < html.indexOf('src="rewriter.js"'));
  assert.ok(html.indexOf('src="rewriter.js"') < html.indexOf('src="private-search.js"'));
  assert.doesNotMatch(html, /<a\s/i);
});

test('typing any query rewrites locally without messages or links; cancel clears without sending', async () => {
  const p = page();
  await tick();
  p.input('original-query', 'I have a bicycle');
  assert.equal(p.nodes['safer-query'].value, 'a person has a bicycle');
  p.input('safer-query', 'bicycle repair');
  assert.deepEqual(p.messages, []);
  assert.deepEqual(p.links, []);
  p.nodes.provider.value = 'bing';
  p.click('cancel');
  assert.equal(p.nodes['original-query'].value, '');
  assert.equal(p.nodes['safer-query'].value, '');
  assert.equal(p.nodes.provider.value, '');
  assert.equal(p.document.activeElement, p.nodes['original-query']);
  assert.deepEqual(p.messages, []);
});

test('safer search requires a provider and opens only the edited query without a referrer', async () => {
  const providers = {
    google: ['www.google.com', '/search', 'q'], bing: ['www.bing.com', '/search', 'q'],
    duckduckgo: ['duckduckgo.com', '/', 'q'], yahoo: ['search.yahoo.com', '/search', 'p'],
    ecosia: ['www.ecosia.org', '/search', 'q'], startpage: ['www.startpage.com', '/sp/search', 'query'],
    brave: ['search.brave.com', '/search', 'q']
  };
  const p = page();
  await tick();
  p.input('original-query', 'I have asthma');
  p.input('safer-query', 'general asthma & care');
  p.click('search-safer');
  assert.equal(p.links.length, 0);
  assert.equal(p.document.activeElement, p.nodes.provider);
  for (const [provider, [host, pathname, parameter]] of Object.entries(providers)) {
    p.nodes.provider.value = provider;
    p.click('search-safer');
    const link = p.links.at(-1);
    const url = new URL(link.href);
    assert.equal(url.protocol, 'https:');
    assert.equal(url.host, host);
    assert.equal(url.pathname, pathname);
    assert.equal(url.searchParams.get(parameter), 'general asthma & care');
    assert.equal(link.rel, 'noopener noreferrer');
    assert.equal(link.target, '_blank');
    assert.equal(link.referrerPolicy, 'no-referrer');
    assert.equal(link.link.removed, true);
  }
  assert.deepEqual(p.messages, []);
});

test('original search needs confirmation and never uses cover or replacement', async () => {
  let confirmed = false;
  const p = page({ settings: { coverTraffic: true, noiseProbability: 0.4 }, random: () => 0, confirm: () => confirmed });
  await tick();
  p.input('original-query', 'I have asthma');
  p.nodes.provider.value = 'brave';
  p.click('search-original');
  assert.equal(p.links.length, 0);
  confirmed = true;
  p.click('search-original');
  assert.equal(new URL(p.links[0].href).searchParams.get('q'), 'I have asthma');
  assert.deepEqual(p.messages, []);
});

test('opted-in safer search uses bounded synthetic replacement and cover queries', async () => {
  const p = page({ settings: { coverTraffic: true, noiseProbability: 2 }, random: () => 0 });
  await tick();
  assert.match(p.nodes['settings-status'].textContent, /40%/);
  assert.match(p.nodes['settings-status'].textContent, /Brave/);
  p.input('original-query', 'I have asthma');
  p.nodes.provider.value = 'google';
  p.click('search-safer');
  assert.equal(new URL(p.links[0].href).searchParams.get('q'), 'how to grow basil indoors');
  assert.equal(p.messages[0].type, 'cover-traffic');
  assert.equal(p.messages[0].queries.length, 2);
  assert.equal(new Set(p.messages[0].queries).size, 2);
  assert.ok(p.messages[0].queries.every(query => !query.includes('asthma')));
  const q = page({ settings: { coverTraffic: true, noiseProbability: 0.4 }, random: () => 0.99 });
  await tick();
  q.input('original-query', 'I have asthma');
  q.nodes.provider.value = 'brave';
  q.click('search-safer');
  assert.equal(new URL(q.links[0].href).searchParams.get('q'), 'a person has asthma');
  assert.equal(q.messages[0].queries.length, 5);
});

test('paused and failed settings never enable optional traffic or Ollama', async () => {
  const p = page({ settings: { enabled: false, coverTraffic: true, noiseProbability: 0.4 }, random: () => 0 });
  await tick();
  assert.equal(p.nodes.ollama.disabled, true);
  assert.match(p.nodes['settings-status'].textContent, /paused/);
  p.input('original-query', 'I have asthma');
  p.nodes.provider.value = 'google';
  p.click('search-safer');
  assert.equal(new URL(p.links[0].href).searchParams.get('q'), 'a person has asthma');
  assert.deepEqual(p.messages, []);
  const failed = page({ settingsPromise: Promise.reject(new Error('storage unavailable')) });
  await tick();
  assert.equal(failed.nodes['search-safer'].disabled, true);
  assert.equal(failed.nodes.ollama.disabled, true);
  assert.match(failed.nodes['settings-status'].textContent, /Could not load/);
});

test('Ollama sends only on request and never overwrites subsequent edits or a cancellation', async () => {
  let resolve;
  const p = page({ sendMessage: () => new Promise(r => { resolve = r; }) });
  await tick();
  p.input('original-query', 'I have asthma');
  p.input('safer-query', 'asthma care');
  const pending = p.click('ollama');
  assert.deepEqual(p.messages, [{ type: 'rewrite-with-ollama', query: 'asthma care', model: 'llama3.2' }]);
  p.click('cancel');
  resolve({ ok: true, text: 'stale result' });
  await pending;
  assert.equal(p.nodes['safer-query'].value, '');
  assert.equal(p.nodes.feedback.textContent, 'Search cleared.');
  assert.deepEqual(p.links, []);
});

test('settings changes during initial load take precedence and update controls', async () => {
  let resolve;
  const settingsPromise = new Promise(r => { resolve = r; });
  const p = page({ settingsPromise });
  p.change({ enabled: { newValue: false } });
  resolve({ enabled: true, coverTraffic: true, noiseProbability: 0, ollamaModel: 'llama3.2' });
  await tick();
  assert.equal(p.nodes.ollama.disabled, true);
  assert.equal(p.nodes['search-safer'].disabled, false);
  assert.match(p.nodes['settings-status'].textContent, /paused/);
  p.change({ enabled: { newValue: true } });
  assert.equal(p.nodes.ollama.disabled, false);
  assert.match(p.nodes['settings-status'].textContent, /Cover traffic is on/);
});
