"""Twiggy Genie — Main FastAPI entry point wiring Commerce API, Remote MCP Server (/mcp), Genie Agent, and Web UI."""

from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.api import auth, chat, commerce, group, voice
from app.config import get_settings
from app.database import SessionLocal, init_db
from app.mcp_server import build_mcp_asgi_app, mcp
from app.seed import seed_database

settings = get_settings()
STATIC_DIR = Path(__file__).resolve().parent / "static"


@asynccontextmanager
async def lifespan(_app: FastAPI):
    # Initialize schema & idempotently seed R001-R120 / D0001-D3000
    init_db()
    with SessionLocal() as db:
        summary = seed_database(db)
        print(f"[Twiggy Genie] DB ready: {summary}")

    # Run MCP Streamable HTTP session manager inside app lifespan
    async with mcp.session_manager.run():
        yield


app = FastAPI(
    title="Twiggy Genie API",
    description="Commerce API + Remote Streamable HTTP MCP Server (/mcp) + Genie AI Ordering Agent",
    version="1.0.0",
    lifespan=lifespan,
)

# Normalize exact /mcp -> /mcp/ internally so POST /mcp never triggers a 307 redirect
# (avoids Authorization-header stripping behind HTTPS proxies and strict MCP clients).
@app.middleware("http")
async def _normalize_mcp_path(request, call_next):
    if request.scope.get("path") == "/mcp":
        request.scope["path"] = "/mcp/"
        if "raw_path" in request.scope:
            request.scope["raw_path"] = b"/mcp/"
    return await call_next(request)

origins = [o.strip() for o in settings.cors_origins.split(",") if o.strip()] or ["*"]
app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# API Routers
app.include_router(auth.router)
app.include_router(commerce.router)
app.include_router(group.router)
app.include_router(chat.router)
app.include_router(voice.router)

# Mount Remote Streamable HTTP MCP Server at /mcp (with per-user Bearer auth)
app.mount("/mcp", build_mcp_asgi_app())

# Serve Web UI static assets
if STATIC_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


@app.get("/health", tags=["system"])
def health():
    return {
        "status": "ok",
        "service": "twiggy-genie",
        "mcp_endpoint": "/mcp",
        "gemini_configured": bool(settings.gemini_api_key),
        "model": settings.gemini_model if settings.gemini_api_key else "fallback-deterministic",
    }


@app.get("/", include_in_schema=False)
def serve_index():
    return FileResponse(str(STATIC_DIR / "index.html"))
