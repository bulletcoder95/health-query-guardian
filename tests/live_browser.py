#!/usr/bin/env python3
"""Live MV3 smoke test. Run: python3 tests/live_browser.py [--engine google] [--mobile] [--action enter|button].

Uses a disposable profile and real websites. Typing can send the synthetic query
to autocomplete services before interception; rewritten searches go to providers.
SKIP and PARTIAL indicate external obstacles, not a complete successful test.
Exit status is 1 on failure, 2 if no selected engine fully passed, else 0.
"""

import argparse
import os
import sys
import tempfile
import time
from pathlib import Path
from urllib.parse import parse_qs, unquote_plus, urlsplit

from playwright.sync_api import Error, TimeoutError as PlaywrightTimeout, sync_playwright


ROOT = Path(__file__).resolve().parent.parent
TEMP_ROOT = os.environ.get("HQG_TEST_TEMP_DIR")
QUERY = "I have asthma"
REWRITE = "a person has asthma"
ENGINES = {
    "google": ("https://www.google.com/", "www.google.com", "/search", "q"),
    "bing": ("https://www.bing.com/", "www.bing.com", "/search", "q"),
    "duckduckgo": ("https://duckduckgo.com/", "duckduckgo.com", "/", "q"),
    "yahoo": ("https://search.yahoo.com/", "search.yahoo.com", "/search", "p"),
    "ecosia": ("https://www.ecosia.org/", "www.ecosia.org", "/search", "q"),
    "startpage": ("https://www.startpage.com/", "www.startpage.com", "/sp/search", "query"),
}
FIELD = 'input[name="q"], textarea[name="q"], input[name="p"], input[name="query"], input[name="text"]'
BLOCK_WORDS = ("captcha", "unusual traffic", "verify you are human", "verify that you are human", "verifying you're not a bot", "access denied", "access to this page has been denied", "enable javascript and cookies", "consent required")


class Skip(Exception):
    pass


def check(condition, message):
    if not condition:
        raise AssertionError(message)


def obstacle(page):
    try:
        text = page.locator("body").inner_text(timeout=2000).lower()
        for word in BLOCK_WORDS:
            if word in text:
                return "provider block: " + word
        if "consent.google.com" in page.url or "consent.yahoo.com" in page.url:
            return "unresolved consent page: " + page.url
    except Error:
        pass
    return None


def consent(page):
    # Prefer rejecting optional cookies; avoid accepting arbitrary page buttons.
    for frame in page.frames:
        for name in ("Reject all", "Reject All", "Decline all", "Decline All", "Accept all", "Accept All", "Agree"):
            try:
                button = frame.get_by_role("button", name=name, exact=True).first
                if button.is_visible(timeout=300):
                    button.click(timeout=3000)
                    return
            except Error:
                continue


def shadow_nodes(cdp):
    document = cdp.send("DOM.getDocument", {"depth": -1, "pierce": True})["root"]
    found = {}

    def walk(node, closed=False):
        closed = closed or node.get("shadowRootType") == "closed"
        attrs = dict(zip(node.get("attributes", [])[::2], node.get("attributes", [])[1::2]))
        if closed:
            if attrs.get("id") == "guardian-title":
                found["title"] = node["nodeId"]
            if attrs.get("id") == "query" and node.get("nodeName") == "TEXTAREA":
                found["query"] = node["nodeId"]
            for name in ("primary", "brave", "feedback"):
                if name in attrs.get("class", "").split():
                    found[name] = node["nodeId"]
        for child in node.get("children", []) + node.get("shadowRoots", []):
            walk(child, closed)

    walk(document)
    return found


def wait_shadow(page, cdp, present=True, timeout=5000):
    end = time.monotonic() + timeout / 1000
    while time.monotonic() < end:
        nodes = shadow_nodes(cdp)
        if not present and "title" not in nodes:
            return nodes
        if present and "title" in nodes and node_value(cdp, nodes["title"], "!!this.getRootNode().querySelector('link').sheet"):
            return nodes
        page.wait_for_timeout(100)
    nodes = shadow_nodes(cdp)
    if present and "title" in nodes:
        raise AssertionError("warning stylesheet did not load")
    return nodes


def node_value(cdp, node_id, expression):
    obj = cdp.send("DOM.resolveNode", {"nodeId": node_id})["object"]["objectId"]
    try:
        result = cdp.send("Runtime.callFunctionOn", {
            "objectId": obj, "functionDeclaration": "function() { return " + expression + "; }",
            "returnByValue": True,
        })
        check("exceptionDetails" not in result, "CDP could not inspect dialog")
        return result["result"].get("value")
    finally:
        cdp.send("Runtime.releaseObject", {"objectId": obj})


def click_shadow(page, cdp, node_id):
    cdp.send("DOM.scrollIntoViewIfNeeded", {"nodeId": node_id})
    quad = cdp.send("DOM.getBoxModel", {"nodeId": node_id})["model"]["content"]
    page.mouse.click(sum(quad[::2]) / 4, sum(quad[1::2]) / 4)


def target_url(url, host, path, param):
    parts = urlsplit(url)
    return (parts.scheme == "https" and parts.hostname == host and parts.path == path
            and parse_qs(parts.query).get(param) == [REWRITE])


def run_engine(browser, name, spec, action):
    homepage, host, path, param = spec
    page = browser.new_page()
    attempted_original = []
    navigations = []
    responses = []
    failures = []
    external_skips = []

    def route_request(route):
        request = route.request
        parts = urlsplit(request.url)
        search_endpoint = any(parts.hostname == engine[1] and parts.path == engine[2] for engine in ENGINES.values())
        search_endpoint = search_endpoint or (parts.hostname == "search.brave.com" and parts.path == "/search")
        if search_endpoint or (request.is_navigation_request() and request.resource_type == "document"):
            decoded = unquote_plus(request.url + " " + (request.post_data or ""))
            if QUERY.lower() in decoded.lower():
                attempted_original.append(request.method + " " + request.url)
                route.abort()
                return
        route.continue_()

    def record(request):
        if request.is_navigation_request() and request.resource_type == "document":
            navigations.append(request.url)

    def record_response(response):
        if response.request.is_navigation_request() and response.request.resource_type == "document":
            responses.append((response.url, response.status))

    def record_failure(request):
        if request.is_navigation_request() and request.resource_type == "document":
            failures.append((request.url, request.failure))

    def destination_status(destination, target, label):
        # Extension-created tabs can start their first request before Playwright
        # attaches its network listeners. Navigation timing covers that case.
        if not any(target(url) for url, _ in responses + failures):
            try:
                destination.wait_for_function("""() => {
                    const n = performance.getEntriesByType('navigation')[0];
                    return location.href !== 'about:blank' && n && n.responseEnd > 0;
                }""", timeout=10000)
            except Error:
                pass
        try:
            destination.wait_for_load_state("domcontentloaded", timeout=10000)
        except Error as exc:
            external_skips.append(label + " page load: " + str(exc).splitlines()[0])
            return
        matching = [(url, status) for url, status in responses if target(url)]
        failed = [(url, error) for url, error in failures if target(url)]
        reason = obstacle(destination)
        timing = destination.evaluate("""() => {
            const n = performance.getEntriesByType('navigation')[0];
            return n && {name: n.name, status: n.responseStatus};
        }""")
        if failed:
            external_skips.append(label + " network failure: " + str(failed[-1]))
        elif reason:
            external_skips.append(label + " " + reason)
        elif not target(destination.url):
            external_skips.append(label + " redirected away from rewritten URL: " + destination.url)
        elif not matching:
            if timing and target(timing["name"]) and timing["status"]:
                if timing["status"] != 200:
                    external_skips.append(label + " HTTP " + str(timing["status"]))
                else:
                    print("  " + label + " result HTTP " + str(timing["status"]) + " (navigation timing); final URL: " + destination.url, flush=True)
            else:
                external_skips.append(label + " no document response observed; current URL: " + destination.url)
        elif matching[-1][1] != 200:
            external_skips.append(label + " HTTP " + str(matching[-1][1]))
        else:
            print("  " + label + " result HTTP " + str(matching[-1][1]) + "; final URL: " + destination.url, flush=True)

    browser.route("**/*", route_request)
    browser.on("request", record)
    browser.on("response", record_response)
    browser.on("requestfailed", record_failure)
    try:
        try:
            response = page.goto(homepage, wait_until="domcontentloaded", timeout=20000)
        except Error as exc:
            raise Skip("homepage network error: " + str(exc).splitlines()[0])
        if response is None:
            raise Skip("no homepage document response observed at " + page.url)
        if response.status != 200:
            raise Skip("homepage HTTP " + str(response.status) + " at " + page.url)
        consent(page)
        reason = obstacle(page)
        if reason:
            raise Skip(reason)
        if urlsplit(page.url).hostname != urlsplit(homepage).hostname:
            raise Skip("homepage redirected to " + page.url)

        fields = page.locator(FIELD)
        field = None
        for index in range(fields.count()):
            candidate = fields.nth(index)
            if candidate.is_visible() and candidate.is_enabled():
                field = candidate
                break
        if field is None:
            # A visible search input with a new name is a compatibility failure.
            other = page.locator('input[type="search"], input[role="combobox"], textarea[role="combobox"]')
            if other.count() and other.first.is_visible():
                raise AssertionError("search field does not match extension selectors: " + str(other.first.evaluate("e => e.outerHTML"))[:400])
            raise AssertionError("no usable search field on homepage: " + page.url)

        field.click(timeout=5000)
        page.keyboard.press("ControlOrMeta+A")
        page.keyboard.type(QUERY)
        check(field.input_value() == QUERY, "typing did not enter the synthetic query")
        cdp = browser.new_cdp_session(page)

        def submit_search():
            if action == "enter":
                page.keyboard.press("Enter")
                return
            field_handle = field.element_handle()
            check(field_handle is not None, "search field detached before button submission")
            try:
                form = field.evaluate("e => e.form && e.form.outerHTML.slice(0, 600)")
                check(form, "search field has no associated form; no compatible submit button: " + page.url)
                buttons = page.locator('button, input[type="submit"], input[type="image"]')
                for index in range(buttons.count()):
                    button = buttons.nth(index).element_handle()
                    if button is None:
                        continue
                    try:
                        compatible = button.evaluate("""(e, field) => e.form === field.form &&
                            (e instanceof HTMLButtonElement ? e.type === 'submit' :
                             e.type === 'submit' || e.type === 'image')""", field_handle)
                        if compatible and button.is_visible() and button.is_enabled():
                            print("  Search submit control:", button.evaluate("e => e.outerHTML.slice(0, 400)"), flush=True)
                            button.scroll_into_view_if_needed(timeout=5000)
                            box = button.bounding_box()
                            check(box is not None, "submit button detached before clicking")
                            page.mouse.click(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
                            return
                    finally:
                        button.dispose()
                controls = field.evaluate("""e => Array.from(e.form.elements, c => ({
                    tag: c.tagName, type: c.type, html: c.outerHTML.slice(0, 300),
                    visible: !!c.getClientRects().length, disabled: c.disabled
                }))""")
                raise AssertionError("no visible enabled form-associated submit button; controls: " + repr(controls) + "; form: " + form + "; current URL: " + page.url)
            finally:
                field_handle.dispose()

        submit_search()
        nodes = wait_shadow(page, cdp)
        check(not attempted_original, "original query attempted navigation: " + str(attempted_original))
        if "title" not in nodes:
            reason = obstacle(page)
            if reason:
                raise Skip(reason)
            raise AssertionError("warning did not open after trusted " + action + "; current URL: " + page.url)
        check("query" in nodes and "primary" in nodes and "brave" in nodes, "incomplete closed-shadow dialog")
        rewrite = node_value(cdp, nodes["query"], "this.value")
        check(rewrite == REWRITE, "unexpected rewrite: " + repr(rewrite))
        page.keyboard.press("Escape")
        remaining = wait_shadow(page, cdp, present=False)
        if "title" in remaining:
            focus = node_value(cdp, remaining["title"], "({document: document.activeElement && document.activeElement.outerHTML.slice(0, 300), shadow: this.getRootNode().activeElement && this.getRootNode().activeElement.outerHTML.slice(0, 300)})")
            raise AssertionError("Escape did not close warning; focus: " + repr(focus))
        check(not attempted_original, "original query attempted navigation after cancellation")
        check(field.input_value() == QUERY, "cancellation changed the original field")

        submit_search()
        nodes = wait_shadow(page, cdp)
        check("query" in nodes, "warning did not reopen after cancellation")
        check(node_value(cdp, nodes["query"], "this.value") == REWRITE, "rewrite changed on reopen")

        try:
            with browser.expect_page(timeout=7000) as new_page:
                click_shadow(page, cdp, nodes["brave"])
            brave = new_page.value
            brave_target = lambda url: target_url(str(url), "search.brave.com", "/search", "q")
            try:
                brave.wait_for_url(brave_target, timeout=7000, wait_until="commit")
            except PlaywrightTimeout:
                if not any(brave_target(url) for url in navigations):
                    raise AssertionError("Brave tab did not request the rewritten query; current URL: " + brave.url)
                external_skips.append("Brave rewritten navigation did not commit; current URL: " + brave.url)
            else:
                print("  Brave navigation:", brave.url, flush=True)
                destination_status(brave, brave_target, "Brave")
            brave.close()
        except PlaywrightTimeout:
            raise AssertionError("Brave action did not open a tab with the rewritten query")

        # Brave closes the dialog and returns focus to the search field.
        check("title" not in wait_shadow(page, cdp, present=False), "Brave action did not close warning")
        submit_search()
        nodes = wait_shadow(page, cdp)
        check("primary" in nodes, "warning did not reopen after Brave")
        click_shadow(page, cdp, nodes["primary"])
        try:
            page.wait_for_url(lambda url: target_url(str(url), host, path, param), timeout=10000, wait_until="commit")
        except PlaywrightTimeout:
            intended = [url for url in navigations if target_url(url, host, path, param)]
            if intended:
                raise Skip("rewritten navigation requested but did not commit: " + intended[-1] + "; current URL: " + page.url)
            current = shadow_nodes(cdp)
            feedback = node_value(cdp, current["feedback"], "this.textContent") if "feedback" in current else "dialog closed"
            raise AssertionError("rewritten navigation not observed; current URL: " + page.url + "; feedback: " + repr(feedback) + "; navigations: " + repr(navigations))
        check(not attempted_original, "original query attempted navigation: " + str(attempted_original))
        print("  Rewritten navigation:", page.url, flush=True)
        destination_status(page, lambda url: target_url(str(url), host, path, param), "Engine")
        print("  Verified: warning, rewrite, cancellation, Brave and same-engine URL", flush=True)
        if external_skips:
            print("PARTIAL", name, "; ".join(external_skips), flush=True)
            return "PARTIAL"
        print("PASS", name, "warning, rewrite, cancel, Brave and same-engine navigation", flush=True)
        return "PASS"
    finally:
        browser.remove_listener("request", record)
        browser.remove_listener("response", record_response)
        browser.remove_listener("requestfailed", record_failure)
        browser.unroute("**/*", route_request)
        page.close()
        if attempted_original:
            raise AssertionError("blocked original-query search/navigation request: " + str(attempted_original))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", action="append", choices=ENGINES, help="engine to test (repeatable; default: all)")
    parser.add_argument("--action", choices=("enter", "button"), default="enter", help="search submission method (default: enter)")
    parser.add_argument("--mobile", action="store_true", help="emulate a 390x844 mobile viewport (desktop user agent)")
    args = parser.parse_args()
    selected = args.engine or list(ENGINES)
    results = []
    try:
        with tempfile.TemporaryDirectory(prefix="guardian-live-", dir=TEMP_ROOT) as profile, sync_playwright() as pw:
            browser = pw.chromium.launch_persistent_context(
                profile, channel="chromium", headless=True,
                args=["--disable-extensions-except=" + str(ROOT), "--load-extension=" + str(ROOT)],
                **({"viewport": {"width": 390, "height": 844}, "is_mobile": True, "has_touch": True} if args.mobile else {}),
            )
            try:
                if not browser.service_workers:
                    browser.wait_for_event("serviceworker", timeout=10000)
                print("Extension worker:", browser.service_workers[0].url, flush=True)
                for name in selected:
                    print("RUN", name, ENGINES[name][0], "action=" + args.action, "viewport=" + ("mobile 390x844" if args.mobile else "desktop"), flush=True)
                    try:
                        result = run_engine(browser, name, ENGINES[name], args.action)
                    except Skip as exc:
                        result = "SKIP"
                        print("SKIP", name, str(exc), flush=True)
                    except Exception as exc:
                        result = "FAIL"
                        print("FAIL", name, type(exc).__name__ + ":", str(exc), flush=True)
                    results.append((name, result))
            finally:
                browser.close()
    except Exception as exc:
        print("FAIL browser setup:", type(exc).__name__ + ":", str(exc), flush=True)
        return 1
    print("Summary:", ", ".join(name + "=" + result for name, result in results), flush=True)
    if any(result == "FAIL" for _, result in results):
        return 1
    return 2 if not any(result == "PASS" for _, result in results) else 0


if __name__ == "__main__":
    sys.exit(main())
