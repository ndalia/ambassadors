from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from .api import router
from .config import get_settings
from .engine import runner
from .seed import ensure_seeded


@asynccontextmanager
async def lifespan(app: FastAPI):
    ensure_seeded()
    runner.start()
    yield
    runner.stop()


app = FastAPI(title="Ambassadors demo", lifespan=lifespan)
app.include_router(router)

frontend: Path = get_settings().frontend_dir
if frontend.exists():
    app.mount("/_next", StaticFiles(directory=frontend / "_next"), name="next-assets")

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str):
        candidates = [frontend / path, frontend / f"{path}.html", frontend / path / "index.html"]
        for candidate in candidates:
            if path and candidate.is_file() and frontend in candidate.resolve().parents:
                return FileResponse(candidate)
        return FileResponse(frontend / "index.html")
