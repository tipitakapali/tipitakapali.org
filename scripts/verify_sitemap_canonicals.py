#!/usr/bin/env python3
"""Check that every sitemap <loc> is self-canonical on a running server.

Mirrors epitaka.org/web_server/scripts/verify_sitemap_canonicals.py:
A <loc> whose HTML declares a different canonical (such as collapsing to the
homepage) or redirects elsewhere is a URL Google will refuse to index as
advertised.

Usage:
    python3 scripts/verify_sitemap_canonicals.py http://127.0.0.1:3000 --main-limit 30 --sample 20
    python3 scripts/verify_sitemap_canonicals.py https://tipitakapali.org --main-limit 50 --sample 40

Exit code 0 = every checked URL returns 200 without redirect, declares a
matching self-canonical, is not noindex, and contains no SearchAction; 1 = issues found.
"""
import argparse
import glob
import os
import random
import re
import ssl
import sys
import urllib.error
import urllib.parse
import urllib.request

DEFAULT_PUBLIC_DIR = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    "public",
)

LOC_RE = re.compile(r"<loc>(.*?)</loc>")
CANON_RE = re.compile(r'<link\s+rel=["\']canonical["\']\s+href=["\']([^"\']*)["\']', re.I)
ROBOTS_RE = re.compile(r'<meta\s+name=["\']robots["\']\s+content=["\']([^"\']*)["\']', re.I)
TAG_RE = re.compile(r"<(?:script|style)\b[^>]*>[\s\S]*?</(?:script|style)>|<[^>]+>", re.I)


def url_path(url: str) -> str:
    parsed = urllib.parse.urlparse(url)
    path = urllib.parse.unquote(parsed.path or "/")
    return path if path else "/"


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Treat 3xx as a finding instead of silently following it."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def build_opener() -> urllib.request.OpenerDirector:
    try:
        import certifi
        context = ssl.create_default_context(cafile=certifi.where())
    except ImportError:
        context = ssl.create_default_context()
    return urllib.request.build_opener(
        urllib.request.HTTPSHandler(context=context),
        _NoRedirect(),
    )


def fetch(opener, base: str, url: str, timeout: int):
    path = url_path(url)
    req = urllib.request.Request(
        base + urllib.parse.quote(path, safe="/"),
        headers={"User-Agent": "tipitakapali-canonical-check"},
    )
    try:
        resp = opener.open(req, timeout=timeout)
    except urllib.error.HTTPError as exc:
        if 300 <= exc.code < 400:
            location = exc.headers.get("Location") or ""
            return exc.code, (url_path(location) or path), None, False, False, 0
        return exc.code, path, None, False, False, 0

    with resp:
        html = resp.read().decode("utf-8", "replace")
        canon = CANON_RE.search(html)
        robots = ROBOTS_RE.search(html)
        is_noindex = bool(robots and "noindex" in robots.group(1).lower())
        text_only = re.sub(r"\s+", " ", TAG_RE.sub(" ", html)).strip()
        words = len(text_only.split()) if text_only else 0
        return (
            resp.status,
            url_path(resp.geturl()),
            (url_path(canon.group(1)) if canon else None),
            "SearchAction" in html,
            is_noindex,
            words,
        )


def check(opener, base: str, locs, label: str, timeout: int) -> int:
    bad, redirected, search_action, noindex, http_errors, req_errors = [], [], [], [], [], []
    word_counts = []
    for loc in locs:
        try:
            status, final, canon, has_sa, is_noidx, words = fetch(opener, base, loc, timeout)
        except Exception as exc:
            req_errors.append((loc, str(exc)))
            continue
        if status >= 400:
            http_errors.append((loc, status))
            continue
        if 300 <= status < 400 or final != url_path(loc):
            redirected.append((loc, final))
            continue
        if has_sa:
            search_action.append(loc)
        if is_noidx:
            noindex.append(loc)
        if canon != url_path(loc):
            bad.append((loc, canon))
        word_counts.append(words)

    avg_words = round(sum(word_counts) / len(word_counts)) if word_counts else 0
    print(f"\n=== {label}: {len(locs)} URLs (avg words: {avg_words}) ===")
    print(f"  not self-canonical : {len(bad)}")
    print(f"  redirected         : {len(redirected)}")
    print(f"  noindex meta       : {len(noindex)}")
    print(f"  SearchAction found : {len(search_action)}")
    print(f"  HTTP 4xx/5xx       : {len(http_errors)}")
    print(f"  request errors     : {len(req_errors)}")
    for loc, canon in bad[:10]:
        print(f"    MISMATCH {url_path(loc)}  ->  canonical {canon}")
    for loc, final in redirected[:5]:
        print(f"    redirect {url_path(loc)} -> {final}")
    for loc in noindex[:5]:
        print(f"    NOINDEX  {url_path(loc)}")
    for loc, st in http_errors[:5]:
        print(f"    HTTP {st}  {url_path(loc)}")
    for loc, exc in req_errors[:5]:
        print(f"    ERROR    {url_path(loc)}: {exc}")
    return len(bad) + len(redirected) + len(noindex) + len(search_action) + len(http_errors) + len(req_errors)


def main() -> int:
    ap = argparse.ArgumentParser(description="Verify TipitakaPali.org sitemap URLs return 200 + matching self-canonical.")
    ap.add_argument("base", nargs="?", default="http://127.0.0.1:3000", help="origin to check (default: %(default)s)")
    ap.add_argument("--sitemap-dir", default=DEFAULT_PUBLIC_DIR, help="directory holding sitemap*.xml")
    ap.add_argument("--main-limit", type=int, default=0, help="max URLs from sitemap-main.xml (0 = all)")
    ap.add_argument("--sample", type=int, default=39, help="random URLs across child script/lang sitemaps")
    ap.add_argument("--timeout", type=int, default=30)
    args = ap.parse_args()

    base = args.base.rstrip("/")
    opener = build_opener()
    total = failures = 0

    main_path = os.path.join(args.sitemap_dir, "sitemap-main.xml")
    if os.path.isfile(main_path):
        with open(main_path, encoding="utf-8") as f:
            locs = LOC_RE.findall(f.read())
        if args.main_limit and args.main_limit > 0 and len(locs) > args.main_limit:
            random.seed(1)
            # Always keep all site hubs + sample of books/chapters
            hubs = [u for u in locs if "/book/" not in u]
            rest = [u for u in locs if "/book/" in u]
            need = max(0, args.main_limit - len(hubs))
            locs = hubs + random.sample(rest, min(need, len(rest)))
        failures += check(opener, base, locs, "sitemap-main.xml", args.timeout)
        total += len(locs)

    child_files = sorted(
        p for p in glob.glob(os.path.join(args.sitemap_dir, "sitemap-*.xml"))
        if os.path.basename(p) != "sitemap-main.xml"
    )
    if child_files and args.sample:
        random.seed(1)
        sample = []
        for path in random.sample(child_files, min(args.sample, len(child_files))):
            with open(path, encoding="utf-8") as f:
                c_locs = LOC_RE.findall(f.read())
            if c_locs:
                sample.append(random.choice(c_locs))
        if sample:
            failures += check(
                opener,
                base,
                sample,
                f"{len(sample)} random URLs across {len(child_files)} script/lang sitemaps",
                args.timeout,
            )
            total += len(sample)

    print(f"\nTOTAL: {total} URLs checked, {failures} problem(s)")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
