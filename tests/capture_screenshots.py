#!/usr/bin/env python3
"""Capture the real extension UI offline in a disposable Chromium profile."""

import os
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

from live_browser import node_value, wait_shadow


ROOT = Path(__file__).resolve().parent.parent
OUTPUT = ROOT / "docs" / "screenshots"
TEMP_ROOT = os.environ.get("HQG_TEST_TEMP_DIR")
QUERY = "I have asthma"
REWRITE = "a person has asthma"
MOCK_PAGE = """<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Mock search page</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; font-family: Arial, sans-serif; color: #283a34; background: #fafbf9; }
  header { display: flex; justify-content: space-between; padding: 28px 42px; font-size: 13px; color: #66766d; }
  .badge { border: 1px solid #cddbd0; padding: 8px 12px; border-radius: 20px; }
  main { width: min(620px, 90%); margin: 135px auto 0; text-align: center; }
  h1 { font-family: Georgia, serif; font-weight: 400; font-size: 42px; margin: 0 0 12px; }
  p { color: #718076; font-size: 14px; margin: 0 0 28px; }
  input { width: 100%; border: 1px solid #d2ddd3; border-radius: 28px; padding: 17px 24px; font-size: 16px; background: white; }
  button { margin-top: 22px; border: 1px solid #e4ebe3; border-radius: 8px; background: #f1f5f0; padding: 11px 18px; color: #42584a; }
  footer { position: fixed; bottom: 0; width: 100%; padding: 22px 42px; background: #f0f4ef; color: #78897d; font-size: 12px; }
</style></head><body>
<header><span>Search demonstration</span><span class="badge">FICTIONAL LOCAL MOCK</span></header>
<main><h1>Search, simply.</h1><p>A fictional page for demonstrating search review.</p>
<form action="/search"><input name="q" aria-label="Search" autocomplete="off"><br><button type="submit">Search</button></form></main>
<footer>Mock page &middot; No provider requests</footer></body></html>"""


def main():
    with tempfile.TemporaryDirectory(prefix="guardian-screenshots-", dir=TEMP_ROOT) as profile, sync_playwright() as pw:
        context = pw.chromium.launch_persistent_context(
            profile, channel="chromium", headless=True,
            viewport={"width": 1280, "height": 900},
            proxy={"server": "http://127.0.0.1:9", "bypass": "<-loopback>"},
            args=["--disable-extensions-except=" + str(ROOT), "--load-extension=" + str(ROOT),
                  "--disable-background-networking", "--disable-quic",
                  "--host-resolver-rules=MAP * ~NOTFOUND"],
        )
        try:
            blocked = []

            def route_request(route):
                request = route.request
                url = urlsplit(request.url)
                if url.scheme == "chrome-extension":
                    route.continue_()
                elif request.url == "https://www.google.com/" and request.is_navigation_request():
                    route.fulfill(status=200, content_type="text/html", body=MOCK_PAGE)
                else:
                    blocked.append(request.url)
                    route.abort()

            context.route("**/*", route_request)
            worker = context.service_workers[0] if context.service_workers else context.wait_for_event("serviceworker", timeout=15000)
            extension_id = urlsplit(worker.url).netloc
            # Context routing cannot intercept extension service worker fetches.
            worker.evaluate("""() => {
                globalThis.captureFetchCount = 0;
                globalThis.fetch = async () => { globalThis.captureFetchCount++; throw new Error('Offline capture'); };
            }""")

            popup = context.new_page()
            context.new_cdp_session(popup).send("Emulation.setDeviceMetricsOverride", {
                "width": 380, "height": 900, "deviceScaleFactor": 2, "mobile": False,
            })
            popup.goto(f"chrome-extension://{extension_id}/popup.html", wait_until="load")
            expect(popup.locator("#enabled")).to_be_enabled()
            expect(popup.locator("#enabled")).to_be_checked()
            expect(popup.locator("#cover-traffic")).not_to_be_checked()
            expect(popup.locator("#noise-probability")).to_have_value("0")
            expect(popup.locator("#ollama-model")).to_have_value("llama3.2")
            expect(popup.locator("#save-status")).to_have_text("Settings stored on this device.")
            popup.screenshot(path=str(OUTPUT / "popup.png"), full_page=True, animations="disabled", caret="hide")

            page = context.new_page()
            page.goto(f"chrome-extension://{extension_id}/private-search.html", wait_until="load")
            expect(page.locator("#search-safer")).to_be_enabled()
            page.locator("#original-query").click()
            page.keyboard.type(QUERY)
            expect(page.locator("#safer-query")).to_have_value(REWRITE)
            page.locator("#provider").select_option("brave")
            expect(page.locator("#settings-status")).to_have_text("Cover traffic and synthetic replacement are off.")
            page.screenshot(path=str(OUTPUT / "private-search.png"), full_page=True, animations="disabled", caret="hide")

            mock = context.new_page()
            mock.goto("https://www.google.com/", wait_until="load")
            mock.evaluate("""() => {
                window.captureEvents = [];
                window.addEventListener('input', e => window.captureEvents.push([e.type, e.isTrusted]), true);
                window.addEventListener('keydown', e => {
                    if (e.key === 'Enter') window.captureEvents.push([e.key, e.isTrusted]);
                }, true);
            }""")
            field = mock.locator('input[name="q"]')
            field.click()
            mock.keyboard.type(QUERY)
            expect(field).to_have_value(QUERY)
            cdp = context.new_cdp_session(mock)
            mock.keyboard.press("Enter")
            nodes = wait_shadow(mock, cdp, timeout=10000)
            assert "query" in nodes, "closed-shadow review dialog did not open with its stylesheet loaded"
            assert node_value(cdp, nodes["query"], "this.value") == REWRITE
            assert node_value(cdp, nodes["query"], "getComputedStyle(this.getRootNode().querySelector('.backdrop')).position") == "fixed"
            events = mock.evaluate("window.captureEvents")
            assert ["Enter", True] in events and any(event == ["input", True] for event in events), events
            assert mock.url == "https://www.google.com/", "mock page navigated away"
            mock.screenshot(path=str(OUTPUT / "review-dialog.png"), animations="disabled", caret="hide")

            assert not blocked, f"unexpected network requests blocked: {blocked}"
            assert worker.evaluate("globalThis.captureFetchCount") == 0, "extension worker attempted a fetch"
            print("Captured popup defaults, local rewrite, and styled closed-shadow dialog; no external requests.")
        finally:
            context.close()


if __name__ == "__main__":
    main()
