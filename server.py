import asyncio
import base64
import hashlib
import json
import os
import secrets
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any
from urllib.parse import urlencode

import uvicorn
from aiohttp import web
from mcp.server.mcpserver import MCPServer
from mcp.server.transport_security import TransportSecuritySettings
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse, RedirectResponse, Response

# --- Network & OAuth Configuration ---
BASE_DIR = Path(__file__).resolve().parent
TOKENS_FILE = BASE_DIR / "oauth_tokens.json"

MCP_HOST = os.getenv("MCP_HOST", "192.168.1.135")
MCP_PORT = int(os.getenv("MCP_PORT", "8000"))
BRIDGE_HOST = os.getenv("FOUNDRY_BRIDGE_HOST", "192.168.1.135")
BRIDGE_PORT = int(os.getenv("FOUNDRY_BRIDGE_PORT", "3000"))

PUBLIC_BASE_URL = os.getenv("PUBLIC_BASE_URL", "https://foundry.cardenas.family").rstrip("/")
OAUTH_CLIENT_ID = os.getenv("FOUNDRY_OAUTH_CLIENT_ID", "foundry-gemini-client")
OAUTH_CLIENT_SECRET = os.getenv("FOUNDRY_OAUTH_CLIENT_SECRET", "CHANGE_ME_TO_A_STRONG_SECRET")

CORS_HEADERS = {
    "Access-Control-Allow-Origin": PUBLIC_BASE_URL,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
}


def load_tokens() -> dict[str, float]:
    if not TOKENS_FILE.exists():
        return {}
    try:
        data = json.loads(TOKENS_FILE.read_text(encoding="utf-8"))
        now = time.time()
        return {k: float(v) for k, v in data.items() if float(v) > now}
    except Exception as exc:
        print(f"Warning: failed to load {TOKENS_FILE}: {exc}")
        return {}


def save_tokens(tokens: dict[str, float]) -> None:
    try:
        now = time.time()
        valid = {k: v for k, v in tokens.items() if v > now}
        TOKENS_FILE.write_text(json.dumps(valid, indent=2), encoding="utf-8")
    except Exception as exc:
        print(f"Warning: failed to save {TOKENS_FILE}: {exc}")


# Persistent OAuth state (survives systemd restarts & reboots)
AUTH_CODES: dict[str, dict[str, Any]] = {}
ACCESS_TOKENS: dict[str, float] = load_tokens()

# Loop-safe command bridge state
PENDING_COMMANDS: list[dict[str, Any]] = []
PENDING_RESULTS: dict[str, asyncio.Future[Any]] = {}
COMMAND_EVENT: asyncio.Event | None = None


async def execute_in_foundry(action: str, payload: dict[str, Any], timeout: float = 25.0) -> Any:
    """Enqueue an action for the Foundry VTT GM browser client and await its result."""
    cmd_id = str(uuid.uuid4())
    loop = asyncio.get_running_loop()
    fut: asyncio.Future[Any] = loop.create_future()
    PENDING_RESULTS[cmd_id] = fut

    PENDING_COMMANDS.append({
        "id": cmd_id,
        "action": action,
        "payload": payload,
    })
    if COMMAND_EVENT is not None:
        COMMAND_EVENT.set()

    try:
        return await asyncio.wait_for(fut, timeout=timeout)
    except asyncio.TimeoutError:
        PENDING_RESULTS.pop(cmd_id, None)
        return {
            "error": (
                "Timed out waiting for Foundry VTT browser client. "
                "Verify a GM is logged into the active world with the AI Companion module enabled."
            )
        }


# --- Foundry Bridge HTTP Handlers (Port 3000) ---
async def handle_bridge_options(request: web.Request) -> web.Response:
    return web.Response(status=204, headers=CORS_HEADERS)


async def handle_bridge_poll(request: web.Request) -> web.Response:
    """Long-poll endpoint called by Foundry VTT's main.js every ~15s."""
    global COMMAND_EVENT
    if COMMAND_EVENT is None:
        COMMAND_EVENT = asyncio.Event()

    if PENDING_COMMANDS:
        cmd = PENDING_COMMANDS.pop(0)
        if not PENDING_COMMANDS:
            COMMAND_EVENT.clear()
        return web.json_response({"command": cmd}, headers=CORS_HEADERS)

    try:
        await asyncio.wait_for(COMMAND_EVENT.wait(), timeout=15.0)
    except asyncio.TimeoutError:
        return web.json_response({"command": None}, headers=CORS_HEADERS)

    if PENDING_COMMANDS:
        cmd = PENDING_COMMANDS.pop(0)
        if not PENDING_COMMANDS:
            COMMAND_EVENT.clear()
        return web.json_response({"command": cmd}, headers=CORS_HEADERS)

    return web.json_response({"command": None}, headers=CORS_HEADERS)


async def handle_bridge_result(request: web.Request) -> web.Response:
    """Endpoint where Foundry VTT posts back execution results."""
    data = await request.json()
    cmd_id = data.get("id")
    fut = PENDING_RESULTS.pop(cmd_id, None)
    if fut and not fut.done():
        if "error" in data and data["error"]:
            fut.set_result({"error": data["error"]})
        else:
            fut.set_result(data.get("result", {"status": "ok"}))
    return web.json_response({"ok": True}, headers=CORS_HEADERS)


async def handle_bridge_health(request: web.Request) -> web.Response:
    return web.json_response(
        {"status": "ok", "queued": len(PENDING_COMMANDS), "pending": len(PENDING_RESULTS)},
        headers=CORS_HEADERS,
    )


@asynccontextmanager
async def lifespan(app: Any):
    """Run the internal Foundry bridge HTTP server on the active Uvicorn event loop."""
    global COMMAND_EVENT
    COMMAND_EVENT = asyncio.Event()

    bridge_app = web.Application(client_max_size=20 * 1024 * 1024)
    bridge_app.router.add_route("OPTIONS", "/{tail:.*}", handle_bridge_options)
    bridge_app.router.add_get("/poll", handle_bridge_poll)
    bridge_app.router.add_post("/result", handle_bridge_result)
    bridge_app.router.add_get("/health", handle_bridge_health)

    runner = web.AppRunner(bridge_app)
    await runner.setup()
    site = web.TCPSite(runner, BRIDGE_HOST, BRIDGE_PORT)
    await site.start()
    print(f"Foundry bridge listening on http://{BRIDGE_HOST}:{BRIDGE_PORT}")
    try:
        yield
    finally:
        await runner.cleanup()


# --- MCP Server & Foundry VTT Tools ---
mcp = MCPServer("foundry-vtt", lifespan=lifespan)


@mcp.tool()
async def get_active_scene() -> dict[str, Any]:
    """Get the currently active Foundry VTT scene name, dimensions, and tokens on the canvas."""
    return await execute_in_foundry("get_active_scene", {})


@mcp.tool()
async def get_combat_tracker() -> dict[str, Any]:
    """Get the active combat encounter in Foundry VTT, including round, turn, and initiative order."""
    return await execute_in_foundry("get_combat_tracker", {})


@mcp.tool()
async def list_actors(actor_type: str = "") -> dict[str, Any]:
    """List actors in the Foundry VTT world (optionally filtered by type such as 'character' or 'npc')."""
    return await execute_in_foundry("list_actors", {"type": actor_type})


@mcp.tool()
async def get_actor_details(actor_name_or_id: str) -> dict[str, Any]:
    """Get detailed stats, HP, AC, attributes, and items for a specific Foundry VTT actor."""
    return await execute_in_foundry("get_actor_details", {"query": actor_name_or_id})


@mcp.tool()
async def update_actor(
    actor_name_or_id: str,
    updates: dict[str, Any] | None = None,
    items_to_create: list[dict[str, Any]] | None = None,
    image_base64: str = "",
    image_filename: str = "",
    update_token_image: bool = True,
) -> dict[str, Any]:
    """Update a Foundry VTT actor's fields (e.g., name, system.attributes.hp.max, system.details.biography.value), add items/features/weapons, and/or upload a portrait image (base64) to apply to the actor and prototype token."""
    return await execute_in_foundry(
        "update_actor",
        {
            "query": actor_name_or_id,
            "updates": updates or {},
            "items_to_create": items_to_create or [],
            "image_base64": image_base64,
            "image_filename": image_filename,
            "update_token_image": update_token_image,
        },
        timeout=35.0,
    )


@mcp.tool()
async def roll_dice(formula: str, flavor: str = "", whisper_gm: bool = False) -> dict[str, Any]:
    """Roll dice in Foundry VTT chat (e.g., '1d20+5', '4d6kh3') and return the total and breakdown."""
    return await execute_in_foundry(
        "roll_dice",
        {"formula": formula, "flavor": flavor, "whisper_gm": whisper_gm},
    )


@mcp.tool()
async def send_chat_message(content: str, speaker: str = "Game Master", whisper_gm: bool = False) -> dict[str, Any]:
    """Post a formatted HTML or plain-text message to Foundry VTT chat."""
    return await execute_in_foundry(
        "send_chat_message",
        {"content": content, "speaker": speaker, "whisper_gm": whisper_gm},
    )


@mcp.tool()
async def update_token_hp(token_name_or_id: str, new_hp: int) -> dict[str, Any]:
    """Set the current hit points (system.attributes.hp.value) of a token or actor in Foundry VTT."""
    return await execute_in_foundry(
        "update_token_hp",
        {"query": token_name_or_id, "hp": new_hp},
    )


@mcp.tool()
async def list_journals() -> dict[str, Any]:
    """List all journal entries and page titles available in the Foundry VTT world."""
    return await execute_in_foundry("list_journals", {})


@mcp.tool()
async def read_journal(journal_name_or_id: str) -> dict[str, Any]:
    """Read the text content of all pages inside a specific Foundry VTT journal entry."""
    return await execute_in_foundry("read_journal", {"query": journal_name_or_id})


# --- OAuth 2.0 Discovery, Authorization & Token Endpoints ---
@mcp.custom_route("/.well-known/oauth-authorization-server", methods=["GET"])
async def oauth_metadata(request: Request) -> Response:
    return JSONResponse({
        "issuer": PUBLIC_BASE_URL,
        "authorization_endpoint": f"{PUBLIC_BASE_URL}/authorize",
        "token_endpoint": f"{PUBLIC_BASE_URL}/token",
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "code_challenge_methods_supported": ["S256", "plain"],
        "token_endpoint_auth_methods_supported": ["client_secret_post", "client_secret_basic"],
    })


@mcp.custom_route("/.well-known/oauth-protected-resource", methods=["GET"])
async def oauth_protected_resource(request: Request) -> Response:
    return JSONResponse({
        "resource": f"{PUBLIC_BASE_URL}/mcp",
        "authorization_servers": [PUBLIC_BASE_URL],
        "bearer_methods_supported": ["header"],
    })


@mcp.custom_route("/authorize", methods=["GET"])
async def oauth_authorize(request: Request) -> Response:
    client_id = request.query_params.get("client_id", "")
    redirect_uri = request.query_params.get("redirect_uri", "")
    state = request.query_params.get("state", "")
    code_challenge = request.query_params.get("code_challenge", "")
    code_challenge_method = request.query_params.get("code_challenge_method", "S256")

    if client_id != OAUTH_CLIENT_ID:
        return JSONResponse({"error": "invalid_client", "error_description": "Unknown client_id"}, status_code=400)
    if not redirect_uri:
        return JSONResponse({"error": "invalid_request", "error_description": "Missing redirect_uri"}, status_code=400)

    code = secrets.token_urlsafe(32)
    AUTH_CODES[code] = {
        "client_id": client_id,
        "redirect_uri": redirect_uri,
        "code_challenge": code_challenge,
        "code_challenge_method": code_challenge_method,
        "expires_at": time.time() + 300,
    }

    params = {"code": code}
    if state:
        params["state"] = state
    separator = "&" if "?" in redirect_uri else "?"
    return RedirectResponse(url=f"{redirect_uri}{separator}{urlencode(params)}", status_code=302)


@mcp.custom_route("/token", methods=["POST"])
async def oauth_token(request: Request) -> Response:
    form = await request.form()
    grant_type = str(form.get("grant_type", ""))
    client_id = str(form.get("client_id", ""))
    client_secret = str(form.get("client_secret", ""))

    auth_header = request.headers.get("authorization", "")
    if auth_header.lower().startswith("basic "):
        try:
            decoded = base64.b64decode(auth_header.split(" ", 1)[1]).decode("utf-8")
            basic_id, basic_secret = decoded.split(":", 1)
            client_id = client_id or basic_id
            client_secret = client_secret or basic_secret
        except Exception:
            pass

    if client_id != OAUTH_CLIENT_ID or not secrets.compare_digest(client_secret, OAUTH_CLIENT_SECRET):
        return JSONResponse({"error": "invalid_client"}, status_code=401)

    if grant_type == "authorization_code":
        code = str(form.get("code", ""))
        code_verifier = str(form.get("code_verifier", ""))
        entry = AUTH_CODES.pop(code, None)

        if not entry or entry["expires_at"] < time.time():
            return JSONResponse({"error": "invalid_grant", "error_description": "Invalid or expired code"}, status_code=400)

        challenge = entry.get("code_challenge", "")
        if challenge:
            if not code_verifier:
                return JSONResponse({"error": "invalid_grant", "error_description": "Missing code_verifier"}, status_code=400)
            if entry.get("code_challenge_method") == "S256":
                digest = hashlib.sha256(code_verifier.encode("ascii")).digest()
                computed = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
            else:
                computed = code_verifier
            if not secrets.compare_digest(computed, challenge):
                return JSONResponse({"error": "invalid_grant", "error_description": "PKCE verification failed"}, status_code=400)

    elif grant_type == "refresh_token":
        pass
    else:
        return JSONResponse({"error": "unsupported_grant_type"}, status_code=400)

    access_token = secrets.token_urlsafe(48)
    refresh_token = secrets.token_urlsafe(48)
    expires_in = 86400 * 30
    ACCESS_TOKENS[access_token] = time.time() + expires_in
    save_tokens(ACCESS_TOKENS)

    return JSONResponse({
        "access_token": access_token,
        "refresh_token": refresh_token,
        "token_type": "Bearer",
        "expires_in": expires_in,
    })


class BearerAuthMiddleware(BaseHTTPMiddleware):
    """Protect /mcp with OAuth Bearer tokens while leaving OAuth discovery/login routes public."""

    async def dispatch(self, request: Request, call_next):
        if request.url.path.startswith("/mcp"):
            auth = request.headers.get("authorization", "")
            if not auth.startswith("Bearer "):
                return JSONResponse(
                    {"error": "unauthorized"},
                    status_code=401,
                    headers={
                        "WWW-Authenticate": (
                            f'Bearer resource_metadata="{PUBLIC_BASE_URL}/.well-known/oauth-protected-resource"'
                        )
                    },
                )
            token = auth.split(" ", 1)[1].strip()
            expiry = ACCESS_TOKENS.get(token)
            if not expiry or expiry < time.time():
                if token in ACCESS_TOKENS:
                    ACCESS_TOKENS.pop(token, None)
                    save_tokens(ACCESS_TOKENS)
                return JSONResponse({"error": "invalid_token"}, status_code=401)

        return await call_next(request)


if __name__ == "__main__":
    security = TransportSecuritySettings(
        enable_dns_rebinding_protection=True,
        allowed_hosts=[
            "foundry.cardenas.family",
            "foundry.cardenas.family:*",
            "192.168.1.135:*",
            "localhost:*",
        ],
        allowed_origins=[
            "https://foundry.cardenas.family",
            "http://192.168.1.135:*",
        ],
    )
    if hasattr(mcp, "settings") and hasattr(mcp.settings, "transport_security"):
        mcp.settings.transport_security = security
        app = mcp.streamable_http_app()
    else:
        app = mcp.streamable_http_app(transport_security=security)

    app.add_middleware(BearerAuthMiddleware)
    uvicorn.run(app, host=MCP_HOST, port=MCP_PORT)
