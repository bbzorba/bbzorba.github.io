"""Render entry point: builds the static site (build.py) and serves _site/.

Render runs `python -m uvicorn main:app --host 0.0.0.0 --port $PORT`.
GitHub Pages does not use this file; it runs build.py in .github/workflows/pages.yml.
"""
import logging

import build
from starlette.applications import Starlette
from starlette.responses import JSONResponse
from starlette.routing import Mount, Route
from starlette.staticfiles import StaticFiles

log = logging.getLogger("main")
_live_repos = build.github_repos


def _repos_with_fallback():
    """Unauthenticated GitHub API calls from shared Render IPs are often rate-limited:
    fall back to the repo list in data/projects.json instead of failing the deploy."""
    try:
        return _live_repos()
    except Exception as exc:  # network error, HTTP 403/429, bad JSON
        log.warning("GitHub API unavailable (%s); using data/projects.json only", exc)
        names = [p["repo"] for g in build.load_json("projects.json")["groups"] for p in g["projects"]]
        return [{"name": n, "html_url": f"https://github.com/{build.GITHUB_USER}/{n}",
                 "language": None, "pushed_at": "", "stargazers_count": 0,
                 "fork": False, "description": ""} for n in names]


build.github_repos = _repos_with_fallback
build.main()  # same output as the GitHub Pages build

SECURITY_HEADERS = [
    (b"strict-transport-security", b"max-age=31536000; includeSubDomains"),
    (b"x-content-type-options", b"nosniff"),
    (b"x-frame-options", b"DENY"),
    (b"referrer-policy", b"strict-origin-when-cross-origin"),
    (b"permissions-policy", b"camera=(), microphone=(), geolocation=()"),
]


class SecurityHeaders:
    """Adds security headers to every response (pages already set a CSP meta tag)."""

    def __init__(self, inner):
        self.inner = inner

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.inner(scope, receive, send)

        async def send_with_headers(message):
            if message["type"] == "http.response.start":
                message.setdefault("headers", [])
                message["headers"] = list(message["headers"]) + SECURITY_HEADERS
            await send(message)

        await self.inner(scope, receive, send_with_headers)


# StaticFiles(html=True) serves index.html for directories and 404.html for misses,
# and refuses paths outside _site.
async def health(request):
    """Render health check (the service was set up with /health)."""
    return JSONResponse({"status": "ok"})


_site = Starlette(routes=[
    Route("/health", health),
    Mount("/", StaticFiles(directory=build.OUT, html=True), name="site"),
])
app = SecurityHeaders(_site)
