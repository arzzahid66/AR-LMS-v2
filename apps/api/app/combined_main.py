"""TEST/STAGING ONLY entrypoint: school API + platform API in one process, one port.

Free tiers give one public port per service, so for the live-testing deploy
(docs/deploy-live-testing.md) both apps run together: `/platform/v1/*` goes to the platform
app, everything else to the school app. Each app keeps its own settings, engine and lifespan.

Trade-off, accepted for testing only: one process holds both database credentials and both
JWT secrets, so a compromise of one side reaches the other. Production (own VPS, RULES R6)
runs `app.main` and `app.platform_main` as separate processes and never imports this module.
"""

from collections.abc import AsyncIterator, MutableMapping
from contextlib import AsyncExitStack, asynccontextmanager
from typing import Any

from app.main import app as school_app
from app.platform_main import app as platform_app

Scope = MutableMapping[str, Any]


@asynccontextmanager
async def _lifespans() -> AsyncIterator[None]:
    async with AsyncExitStack() as stack:
        await stack.enter_async_context(school_app.router.lifespan_context(school_app))
        await stack.enter_async_context(platform_app.router.lifespan_context(platform_app))
        yield


async def app(scope: Scope, receive: Any, send: Any) -> None:
    if scope["type"] == "lifespan":
        async with _lifespans():
            while True:
                message = await receive()
                if message["type"] == "lifespan.startup":
                    await send({"type": "lifespan.startup.complete"})
                elif message["type"] == "lifespan.shutdown":
                    await send({"type": "lifespan.shutdown.complete"})
                    return
        return
    target = platform_app if scope.get("path", "").startswith("/platform/") else school_app
    await target(scope, receive, send)
