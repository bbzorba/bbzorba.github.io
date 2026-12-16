"""Render entry point: builds the static site (build.py) and serves _site/.

Render runs `python -m uvicorn main:app --host 0.0.0.0 --port $PORT`.
GitHub Pages does not use this file; it runs build.py in .github/workflows/pages.yml.
"""
import build
from starlette.applications import Starlette
from starlette.staticfiles import StaticFiles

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
_static = Starlette()
_static.mount("/", StaticFiles(directory=build.OUT, html=True), name="site")
app = SecurityHeaders(_static)
