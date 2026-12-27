"""Vercel entrypoint for the live-testing backend (docs/deploy-live-testing.md).

Vercel project Root Directory is ``apps/api``; its Python runtime loads the top-level
``app`` from this detected entrypoint file (``api/index.py``). A function under ``api/``
only receives ``/api/*`` by default, so ``vercel.json`` rewrites every path
(``/(.*)``) to this function; the original path is preserved for routing below.
The real routing stays in ``app.combined_main`` (school API +
``/platform/v1/*`` platform API, testing only); this module only wraps that ASGI app
in a FastAPI instance, because Vercel's FastAPI detection expects one, and runs both
apps' lifespans (settings check + engine creation) once per function instance.

No migrations, worker or super-admin bootstrap run here: a function invocation is not
a deploy step. Migrations run separately (see the deploy doc) before first use.
"""

import sys
from collections.abc import AsyncIterator
from contextlib import AsyncExitStack, asynccontextmanager
from pathlib import Path

# The project root (apps/api) holds the `app` package; make sure it is importable
# whether Vercel loads this file as api.index or by path.
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fastapi import FastAPI  # noqa: E402

from app.combined_main import app as combined_app  # noqa: E402
from app.main import app as school_app  # noqa: E402
from app.platform_main import app as platform_app  # noqa: E402


@asynccontextmanager
async def _lifespan(_app: FastAPI) -> AsyncIterator[None]:
    async with AsyncExitStack() as stack:
        await stack.enter_async_context(school_app.router.lifespan_context(school_app))
        await stack.enter_async_context(platform_app.router.lifespan_context(platform_app))
        yield


# Docs stay off in every environment here: this entrypoint exists only for the
# deployed testing backend (APP_ENV=production there; see app.main.docs_routes).
app = FastAPI(
    title="FSS LMS API (Vercel live testing)",
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
    lifespan=_lifespan,
)


@app.get("/")
async def root() -> dict[str, str]:
    # Domain root is a status check, not a 404: opening the backend URL in a
    # browser proves the function is reached. No data, no secrets.
    return {"status": "ok", "service": "FSS LMS API"}


app.mount("", combined_app)
