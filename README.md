# Health Query Guardian

**Review health-related searches before sharing them with a search provider.**

Health Query Guardian is a privacy-enhancing Chrome extension that detects many health-related searches, suggests a more general query, and lets you decide what to submit. Its private search page lets you start without sending search suggestions to a provider as you type.

Detection and rewriting use local rules. The extension has no backend or account, and it does not store your queries or search history. Settings are stored locally in Chrome.

> **Privacy first, not privacy guaranteed:** Search engines can still see the query you choose to submit and your IP address. Detection and rewriting are best-effort and can miss sensitive details. [Read the limitations](#privacy-and-limitations) before relying on the extension.

## At a Glance

| Feature | What it does |
| --- | --- |
| Private search | Type and review a query in an extension-owned page before choosing a provider. |
| Search-page review | Shows a warning for detected health searches on supported search pages. |
| Local rewriting | Suggests broader wording and removes some personal details and measurements. |
| Your choice | Edit the suggestion, search it, cancel, or explicitly submit the original. |
| Optional controls | Configure local Ollama rewriting, cover traffic, and synthetic replacement. |

## Install in Chrome

This repository contains an unpacked Chrome extension. No build step is needed.

1. Download this repository and extract it, or clone it with Git.
2. Open Chrome on your computer and visit `chrome://extensions`.
3. Turn on **Developer mode** in the upper-right corner.
4. Click **Load unpacked** and select the repository folder containing `manifest.json`.
5. Open Chrome's extensions menu and pin **Health Query Guardian** for easy access.
6. Reload any search pages that were already open.

After updating the files, click the extension's **Reload** button on `chrome://extensions` and reload any open search pages again.

## How to Use

### 1. Start with Private Search

The private search page is the recommended way to begin: it does not request search suggestions from a provider while you type.

1. Click the Health Query Guardian icon in Chrome's toolbar.
2. Under **Private search**, click **Open**.
3. Enter a query. The extension generates a suggested rewrite locally.
4. Inspect and edit the suggested rewrite. Remove any details you do not want to share.
5. Select a provider and click **Search safer**. The selected query opens in a new tab.
6. To send the original instead, click **Search original** and confirm. Use **Cancel & clear** to clear both fields.

<img src="docs/screenshots/private-search.png" alt="Private search page showing a fictional original query, an editable suggested rewrite, provider selection, and search buttons" width="760">

*Private search with a fictional example. The selected provider still receives the submitted query and your IP.*

### 2. Review a Search on a Supported Page

1. Make sure **Review prompts** are enabled in the extension popup.
2. On a supported search page, type a health-related query and press Enter or use its search button.
3. If the rules detect the query, review and edit the suggestion in the warning dialog.
4. Choose **Search this instead** for the current engine, **Search with Brave**, or **Search original anyway**. Close the dialog or press Escape to cancel.

<img src="docs/screenshots/review-dialog.png" alt="Review dialog with an editable generalized query and buttons to search on the current engine or Brave" width="760">

*The dialog is shown over a fictional, locally mocked search page. A real search site may look different.*

On search-engine pages, suggestions or other requests may be sent **before** the warning appears. Some search paths can bypass the warning entirely. Use **Private search** when you want to avoid provider autocomplete while typing.

### 3. Adjust Privacy Controls

Click the extension icon to open the dashboard. The screenshot below shows the default settings: review prompts on, cover traffic off, and synthetic replacement at 0%.

<img src="docs/screenshots/popup.png" alt="Extension popup showing the private search link, review toggle, cover traffic toggle, replacement slider, and Ollama model setting" width="320">

| Control | How it works |
| --- | --- |
| **Review prompts** | Turns search-page warnings on or off. When off, optional Ollama, cover traffic, and replacement are paused; manual rewriting in Private search still works. |
| **Cover traffic** | Opt-in: sends 2-5 unrelated synthetic searches to Brave alongside a reviewed or private safer search. Brave can see your IP, and requests may be blocked or make you more conspicuous. |
| **Synthetic replacement** | Sets a 0-40% chance of replacing a safer search with an unrelated query. This changes your results. It does not apply when you choose the original. |
| **Local Ollama model** | Sets the model used only when you explicitly request an Ollama rewrite. |

Cover traffic goes to Brave even when you search another provider; that other provider does not receive it. Neither cover traffic nor synthetic replacement is formal differential privacy or guarantees anonymity.

### Optional: Use Ollama

1. Install and start [Ollama](https://ollama.com/) on your computer.
2. Install a local model, for example with `ollama pull llama3.2`.
3. Enter the model name in the extension popup under **Local Ollama model**.
4. In Private search or a review dialog, click **Improve with local Ollama** and review the result before searching.

The edited query is sent to Ollama at `localhost:11434` only when you request it. Depending on your setup, you may need to allow the extension origin with `OLLAMA_ORIGINS`. Use a trusted local model and check your Ollama configuration: the extension cannot verify whether a model or service forwards requests. Model output may be inaccurate or reintroduce sensitive details.

## Supported Search Pages

Search-page warnings support Google, Bing, DuckDuckGo, Yahoo Search, Ecosia, and Startpage. Google support is limited to `google.com`, `google.co.uk`, `google.ca`, `google.com.au`, and `google.co.in`, including their `www` variants. Other country domains are not included.

Private search can send your chosen query to those providers or Brave. Search-engine interfaces can change and may break interception.

## Privacy and Limitations

- Search-page interception is best-effort, not a network firewall. Address-bar searches, suggestion links, page scripts, direct form submissions, unsupported sites, frames, and other paths can bypass it. Autocomplete can send text before a warning appears.
- Detection can miss health queries or flag unrelated searches. Rewriting can leave names, locations, health details, or other identifying information. Always inspect the query; it is not anonymization.
- A provider can associate your submitted query with your IP, account, browser history, timing, or other signals. Brave is a different provider, not a guarantee of anonymity.
- The warning uses a closed Shadow DOM, but the page can still observe or remove its host and infer that an extension is present. This is not an anti-fingerprinting guarantee.
- Ollama inputs are length-limited and control characters are removed, but these measures do not prevent prompt injection. Ollama, its models, and local system logs are outside the extension's control.
- Optional cover traffic and Ollama requests occur only when their respective features are used. Search submissions necessarily send the selected query to the chosen provider.

This extension is a privacy aid, not a medical device or a substitute for professional medical advice.

## Troubleshooting

- **The warning did not appear:** Check that review prompts are on, the domain is supported, and the page was reloaded after installation. Detection and interception can still miss searches; use Private search instead.
- **Private search is unavailable:** Reload the extension at `chrome://extensions`, then reopen its popup.
- **Ollama cannot connect:** Confirm Ollama is running locally, the selected model is installed, and its origin settings permit the extension. Check Ollama's configuration for forwarding.
- **A provider blocks a search:** Search engines may show consent screens, rate limits, or bot checks. These are controlled by the provider.

## Development and Tests

Run the local unit and simulated integration tests with Node.js:

```sh
node --test tests/*.test.js
```

For optional browser tests and screenshot generation, install Python Playwright and Chromium:

```sh
python3 -m pip install playwright
python3 -m playwright install chromium
python3 tests/live_private_search.py
python3 tests/capture_screenshots.py
```

The private-search browser test and screenshot capture use disposable profiles and block external requests. Set `HQG_TEST_TEMP_DIR` to an existing directory to choose where temporary profiles are created. The screenshot capture overwrites the images in `docs/screenshots/`.

The separate live search-engine smoke test contacts real providers and uses the fictional query `I have asthma`. Providers and autocomplete services may receive that query, its rewrite, and your IP:

```sh
python3 tests/live_browser.py
python3 tests/live_browser.py --engine duckduckgo --action button --mobile
```

Use `--engine` to select an engine, `--action button` to test a search button, and `--mobile` for a mobile-sized viewport with a desktop user agent. `PARTIAL` and `SKIP` indicate provider blocks or incomplete verification, not full passes. Exit code `1` indicates a test failure; `2` means no selected engine fully passed.

Browser automation uses Playwright's Chromium with a disposable profile, not your existing Chrome profile. It does not replace manual testing, including optional Ollama and cover traffic.

## License

This project is licensed under the [Apache License 2.0](LICENSE).
