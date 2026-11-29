#!/usr/bin/env python3
"""Offline, disposable-profile Chromium smoke test for the private search UI.

Run: HQG_TEST_TEMP_DIR=/path/to/temp python3 tests/live_private_search.py
"""

import os
import sys
import tempfile
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parent.parent
ORIGINAL = "I have asthma"
REWRITE = "a person has asthma"
EDITED = "general asthma & care"


def check(condition, message):
    if not condition:
        raise AssertionError(message)


def storage(page):
    return page.evaluate("""async () => ({
        local: await chrome.storage.local.get(null),
        sync: await chrome.storage.sync.get(null),
        session: await chrome.storage.session.get(null),
        localStorage: {...localStorage},
        sessionStorage: {...sessionStorage},
        databases: (await indexedDB.databases()).map(db => db.name).sort()
    })""")


def run(context):
    requests = []
    unexpected = []
    submitting = False

    def route_request(route):
        request = route.request
        url = urlsplit(request.url)
        if url.scheme == "chrome-extension":
            route.continue_()
            return
        headers = request.all_headers()
        requests.append({"url": request.url, "method": request.method, "headers": headers})
        expected = (submitting and url.scheme == "https" and url.netloc == "search.brave.com"
                    and url.path == "/search" and request.method == "GET"
                    and request.is_navigation_request()
                    and parse_qs(url.query) == {"q": [EDITED]})
        if expected:
            route.fulfill(status=200, content_type="text/html", body="<!doctype html><title>Offline search result</title><p>Dummy result</p>")
        else:
            unexpected.append((url.scheme, url.netloc, url.path, request.method))
            route.abort()

    context.route("**/*", route_request)
    worker = context.service_workers[0] if context.service_workers else context.wait_for_event("serviceworker", timeout=15000)
    extension_id = urlsplit(worker.url).netloc
    check(bool(extension_id), "extension worker did not have an extension ID")
    # Playwright's context routing does not intercept extension service-worker fetches.
    # Block and count them independently; the dead proxy is an additional network guard.
    worker.evaluate("""() => {
        globalThis.smokeFetchCount = 0;
        globalThis.fetch = async () => {
            globalThis.smokeFetchCount++;
            throw new Error('Unexpected worker fetch blocked by smoke test');
        };
    }""")

    popup = context.new_page()
    popup.goto(f"chrome-extension://{extension_id}/popup.html", wait_until="load")
    expect(popup.locator("#enabled")).to_be_enabled()
    expect(popup.locator("#enabled")).to_be_checked()
    expect(popup.locator("#cover-traffic")).not_to_be_checked()
    expect(popup.locator("#noise-probability")).to_have_value("0")
    expect(popup.locator("#ollama-model")).to_have_value("llama3.2")
    expect(popup.locator("#save-status")).to_have_text("Settings stored on this device.")
    link = popup.locator("#private-search-link")
    expect(link).to_be_visible()
    expect(link).to_have_attribute("href", "private-search.html")
    with context.expect_page(timeout=10000) as opened:
        link.click()
    page = opened.value
    page.wait_for_url(f"chrome-extension://{extension_id}/private-search.html", timeout=10000)
    expect(page.locator("#search-safer")).to_be_enabled()
    expect(page.locator("#ollama")).to_be_enabled()
    expect(page.locator("#settings-status")).to_have_text("Cover traffic and synthetic replacement are off.")
    baseline_storage = storage(page)
    page.evaluate("""() => {
        window.smokeInputs = [];
        for (const id of ['original-query', 'safer-query']) {
            document.getElementById(id).addEventListener('input', event => {
                window.smokeInputs.push({id, trusted: event.isTrusted});
            });
        }
        window.smokeMessages = [];
        const send = chrome.runtime.sendMessage.bind(chrome.runtime);
        chrome.runtime.sendMessage = (...args) => {
            window.smokeMessages.push(args[0]?.type);
            return send(...args);
        };
    }""")

    original = page.locator("#original-query")
    safer = page.locator("#safer-query")
    original.click()
    page.keyboard.type(ORIGINAL)
    expect(original).to_have_value(ORIGINAL)
    expect(safer).to_have_value(REWRITE)
    safer.click()
    page.keyboard.press("ControlOrMeta+A")
    page.keyboard.type(EDITED)
    expect(safer).to_have_value(EDITED)
    original.click()
    page.keyboard.press("End")
    page.keyboard.type(" today")
    expect(safer).to_have_value(REWRITE + " today")
    for _ in " today":
        page.keyboard.press("Backspace")
    expect(original).to_have_value(ORIGINAL)
    expect(safer).to_have_value(REWRITE)
    safer.click()
    page.keyboard.press("ControlOrMeta+A")
    page.keyboard.type(EDITED)
    expect(safer).to_have_value(EDITED)
    inputs = page.evaluate("window.smokeInputs")
    check({item["id"] for item in inputs} == {"original-query", "safer-query"} and all(item["trusted"] for item in inputs),
          "input edits were not generated by trusted keyboard events")
    page.locator("#provider").select_option("brave")
    page.wait_for_timeout(500)
    check(not requests and not unexpected, "network request occurred before submission")
    check(page.evaluate("window.smokeMessages") == [], "background message sent while editing")
    check(worker.evaluate("globalThis.smokeFetchCount") == 0, "extension worker attempted a fetch while editing")

    dialogs = []
    page_count = len(context.pages)

    def dismiss(dialog):
        dialogs.append((dialog.type, dialog.message))
        dialog.dismiss()

    page.once("dialog", dismiss)
    page.locator("#search-original").click()
    page.wait_for_timeout(500)
    check(len(dialogs) == 1 and dialogs[0][0] == "confirm" and "original query" in dialogs[0][1].lower(),
          "original search did not show its confirmation")
    check(not requests and not unexpected, "cancelled original search sent a request")
    check(len(context.pages) == page_count, "cancelled original search opened a page")
    check(page.evaluate("window.smokeMessages") == [], "cancelled original search invoked a background operation")
    check(worker.evaluate("globalThis.smokeFetchCount") == 0, "cancelled original search caused a worker fetch")
    check(storage(page) == baseline_storage, "extension storage changed while editing or cancelling")

    page.set_viewport_size({"width": 390, "height": 844})
    dimensions = page.evaluate("""() => ({viewport: document.documentElement.clientWidth,
        document: document.documentElement.scrollWidth, body: document.body.scrollWidth,
        inner: window.innerWidth, height: window.innerHeight})""")
    check(dimensions["inner"] == 390 and dimensions["height"] == 844
          and dimensions["document"] <= dimensions["viewport"]
          and dimensions["body"] <= dimensions["viewport"],
          "private search overflows the 390x844 viewport: " + repr(dimensions))

    submitting = True
    with context.expect_page(timeout=10000) as result:
        page.locator("#search-safer").click()
    destination = result.value
    destination.wait_for_url(lambda url: urlsplit(str(url)).hostname == "search.brave.com", timeout=10000)
    expect(destination).to_have_title("Offline search result")
    expect(page.locator("#feedback")).to_have_text("Search opened in a new tab.")
    page.wait_for_timeout(500)
    parts = urlsplit(destination.url)
    check(parts.scheme == "https" and parts.netloc == "search.brave.com" and parts.path == "/search"
          and parse_qs(parts.query) == {"q": [EDITED]}, "incorrect safer search destination")
    check(len(requests) == 1 and not unexpected, "unexpected network request or request count")
    check("referer" not in requests[0]["headers"], "safer search sent a Referer header")
    check(page.evaluate("window.smokeMessages") == [], "optional background operation invoked")
    check(worker.evaluate("globalThis.smokeFetchCount") == 0, "extension worker attempted a fetch")
    check(storage(page) == baseline_storage, "extension stored query data")
    print("PASS popup defaults, trusted local rewriting and editing, cancelled original, offline Brave navigation, no Referer, storage and mobile layout")


def main():
    try:
        with tempfile.TemporaryDirectory(prefix="guardian-private-", dir=os.environ.get("HQG_TEST_TEMP_DIR")) as profile, sync_playwright() as pw:
            context = pw.chromium.launch_persistent_context(
                profile, channel="chromium", headless=True,
                proxy={"server": "http://127.0.0.1:9", "bypass": "<-loopback>"},
                args=["--disable-extensions-except=" + str(ROOT), "--load-extension=" + str(ROOT),
                      "--disable-background-networking", "--disable-quic",
                      "--host-resolver-rules=MAP * ~NOTFOUND"],
            )
            try:
                run(context)
            finally:
                context.close()
    except Exception as exc:
        print("FAIL", type(exc).__name__ + ":", str(exc), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
