import asyncio
import base64
import hashlib
import html
import ipaddress
import json
import os
import secrets
import socket
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlencode, urljoin, urlparse

import aiohttp
import aiohttp.abc
import uvicorn
from aiohttp import web
from mcp.server.mcpserver import MCPServer
from mcp.server.transport_security import TransportSecuritySettings
from mcp.types import CallToolResult, ImageContent, TextContent, ToolAnnotations
from starlette.requests import Request
from starlette.responses import HTMLResponse, JSONResponse, RedirectResponse, Response

# --- Network & OAuth Configuration ---
BASE_DIR = Path(__file__).resolve().parent
ENV_FILE = BASE_DIR / ".env"
TOKENS_FILE = BASE_DIR / "oauth_tokens.json"


def load_env_file(env_path: Path) -> None:
    """Load key=value pairs from .env if not already present in os.environ."""
    if not env_path.exists():
        return
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        if line.startswith("export "):
            line = line[7:].strip()
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = val


load_env_file(ENV_FILE)

REFRESH_TOKENS_FILE = BASE_DIR / "oauth_refresh_tokens.json"

def load_refresh_tokens() -> set[str]:
    if not REFRESH_TOKENS_FILE.exists():
        return set()
    try:
        return set(json.loads(REFRESH_TOKENS_FILE.read_text(encoding="utf-8")))
    except Exception:
        return set()


def save_refresh_tokens(tokens: set[str]) -> None:
    try:
        REFRESH_TOKENS_FILE.write_text(json.dumps(sorted(tokens), indent=2), encoding="utf-8")
    except Exception as exc:
        print(f"Warning: failed to save {REFRESH_TOKENS_FILE}: {exc}")


REFRESH_TOKENS: set[str] = load_refresh_tokens()

MCP_HOST = os.getenv("MCP_HOST", "192.168.1.135")
MCP_PORT = int(os.getenv("MCP_PORT", "8000"))
BRIDGE_HOST = os.getenv("FOUNDRY_BRIDGE_HOST", "192.168.1.135")
BRIDGE_PORT = int(os.getenv("FOUNDRY_BRIDGE_PORT", "3000"))

PUBLIC_BASE_URL = os.getenv("PUBLIC_BASE_URL", "https://foundry.cardenas.family").rstrip("/")
OAUTH_CLIENT_ID = os.getenv("FOUNDRY_OAUTH_CLIENT_ID", "foundry-gemini-client")
_DEFAULT_CLIENT_SECRET = "CHANGE_ME_TO_A_STRONG_SECRET"
OAUTH_CLIENT_SECRET = os.getenv("FOUNDRY_OAUTH_CLIENT_SECRET", _DEFAULT_CLIENT_SECRET)
# Comma-separated exact redirect URIs (or prefixes ending in '*') that /authorize may redirect to.
OAUTH_ALLOWED_REDIRECT_URIS = [
    u.strip() for u in os.getenv("OAUTH_ALLOWED_REDIRECT_URIS", "").split(",") if u.strip()
]
# Require PKCE code_challenge on /authorize (off by default so confidential Gemini clients without PKCE keep working;
# when code_challenge IS provided, PKCE verification is always enforced).
OAUTH_REQUIRE_PKCE = os.getenv("OAUTH_REQUIRE_PKCE", "0").strip().lower() in {"1", "true", "yes"}

# Shared secret the Foundry GM browser module must send as `X-Bridge-Token` on /poll, /result, /health.
BRIDGE_TOKEN = os.getenv("FOUNDRY_BRIDGE_TOKEN", "").strip()
BRIDGE_BATCH_SIZE = int(os.getenv("FOUNDRY_BRIDGE_BATCH_SIZE", "10"))

# Server-side image fetch limits (SSRF + memory protection).
MAX_IMAGE_BYTES = int(os.getenv("MAX_IMAGE_BYTES", str(15 * 1024 * 1024)))
IMAGE_FETCH_ALLOW_PRIVATE = os.getenv("IMAGE_FETCH_ALLOW_PRIVATE", "0").strip().lower() in {"1", "true", "yes"}

# Allowed browser origins for the Foundry bridge (/poll, /result, /health).
# Comma-separated exact origins or `scheme://host:*` port wildcards.
_default_bridge_origins = [
    PUBLIC_BASE_URL,
    f"http://{BRIDGE_HOST}:*",
    "http://localhost:*",
    "http://127.0.0.1:*",
]
_env_bridge_origins = [
    o.strip().rstrip("/")
    for o in os.getenv("FOUNDRY_BRIDGE_ALLOWED_ORIGINS", "").split(",")
    if o.strip()
]
BRIDGE_ALLOWED_ORIGINS = _env_bridge_origins or _default_bridge_origins

CORS_BASE_HEADERS = {
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Bridge-Token",
    "Access-Control-Max-Age": "600",
    "Vary": "Origin",
}


def _bridge_origin_allowed(origin: str) -> bool:
    if not origin:
        return False
    normalized = origin.rstrip("/")
    for pattern in BRIDGE_ALLOWED_ORIGINS:
        if pattern == "*":
            return True
        if pattern.endswith(":*"):
            prefix = pattern[:-2]
            if normalized == prefix or (
                normalized.startswith(prefix + ":") and normalized[len(prefix) + 1 :].isdigit()
            ):
                return True
        elif normalized == pattern:
            return True
    return False


def _bridge_cors_headers(request: web.Request) -> dict[str, str]:
    headers = dict(CORS_BASE_HEADERS)
    origin = request.headers.get("Origin", "").strip()
    if origin:
        if _bridge_origin_allowed(origin):
            headers["Access-Control-Allow-Origin"] = origin
    else:
        headers["Access-Control-Allow-Origin"] = PUBLIC_BASE_URL
    return headers

if OAUTH_CLIENT_SECRET == _DEFAULT_CLIENT_SECRET:
    print("SECURITY WARNING: FOUNDRY_OAUTH_CLIENT_SECRET is the built-in default. Set a strong secret in .env.")
if not BRIDGE_TOKEN:
    print(
        "SECURITY WARNING: FOUNDRY_BRIDGE_TOKEN is not set; the Foundry bridge (/poll, /result) accepts "
        "unauthenticated requests. Set it in .env and in the AI Companion module settings."
    )
if not OAUTH_ALLOWED_REDIRECT_URIS:
    print(
        "SECURITY WARNING: OAUTH_ALLOWED_REDIRECT_URIS is not set; /authorize will redirect to any URI. "
        "Observed redirect URIs are logged so you can add them."
    )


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
DISPATCHED_COMMANDS: set[str] = set()
COMMAND_EVENT: asyncio.Event | None = None

# Bridge actions that never mutate world state and may run concurrently in the GM browser.
# (capture_scene_snapshot is excluded: it manipulates the shared canvas stage/view.)
READ_ONLY_ACTIONS = {
    "get_combat_tracker",
    "list_actors",
    "get_actor_details",
    "list_compendiums",
    "search_compendium",
    "list_journals",
    "read_journal",
    "list_scenes",
    "get_scene",
    "analyze_scene_layout",
    "search_fa_tokens",
}


def _is_public_ip(ip_str: str) -> bool:
    try:
        ip = ipaddress.ip_address(ip_str)
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    return ip.is_global and not ip.is_multicast


class PublicOnlyResolver(aiohttp.abc.AbstractResolver):
    """aiohttp resolver that refuses hostnames resolving to private/loopback/link-local addresses.
    Resolving and connecting through the same answer closes the DNS-rebinding TOCTOU gap.
    """

    def __init__(self) -> None:
        self._inner = aiohttp.ThreadedResolver()

    async def resolve(self, host: str, port: int = 0, family: int = socket.AF_INET) -> list[dict[str, Any]]:
        infos = await self._inner.resolve(host, port, family)
        if not IMAGE_FETCH_ALLOW_PRIVATE:
            for info in infos:
                if not _is_public_ip(info["host"]):
                    raise RuntimeError(f"Refusing to fetch from non-public address for host '{host}'")
        return infos

    async def close(self) -> None:
        await self._inner.close()


def _validate_fetch_url(url: str) -> str:
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise RuntimeError("Only absolute http(s) image URLs are allowed")
    host = parsed.hostname
    try:
        ipaddress.ip_address(host)
        is_literal = True
    except ValueError:
        is_literal = False
    if is_literal and not IMAGE_FETCH_ALLOW_PRIVATE and not _is_public_ip(host):
        raise RuntimeError("Refusing to fetch from a non-public IP address")
    if not is_literal and host.lower() in {"localhost", "localhost.localdomain"} and not IMAGE_FETCH_ALLOW_PRIVATE:
        raise RuntimeError("Refusing to fetch from localhost")
    return url


async def fetch_image_as_base64(url: str, max_redirects: int = 5) -> tuple[str, str]:
    """Download an image server-side (public hosts only, size-capped) and return (base64_str, inferred_ext)."""
    timeout = aiohttp.ClientTimeout(total=20)
    headers = {"User-Agent": "Foundry-MCP-Bridge/1.0", "Accept": "image/*"}
    connector = aiohttp.TCPConnector(resolver=PublicOnlyResolver())
    current = _validate_fetch_url(url)

    async with aiohttp.ClientSession(timeout=timeout, headers=headers, connector=connector) as session:
        for _ in range(max_redirects + 1):
            async with session.get(current, allow_redirects=False) as resp:
                if resp.status in {301, 302, 303, 307, 308}:
                    location = resp.headers.get("Location", "")
                    if not location:
                        raise RuntimeError("Redirect without Location header")
                    current = _validate_fetch_url(urljoin(current, location))
                    continue
                if resp.status >= 400:
                    raise RuntimeError(f"Failed to download image URL (HTTP {resp.status})")

                content_type = resp.headers.get("Content-Type", "").lower()
                if content_type and not (
                    content_type.startswith("image/") or content_type.startswith("application/octet-stream")
                ):
                    raise RuntimeError(f"URL did not return an image (Content-Type: {content_type})")

                declared = resp.headers.get("Content-Length")
                if declared and declared.isdigit() and int(declared) > MAX_IMAGE_BYTES:
                    raise RuntimeError(f"Image exceeds {MAX_IMAGE_BYTES // (1024 * 1024)} MB limit")

                chunks: list[bytes] = []
                total = 0
                async for chunk in resp.content.iter_chunked(64 * 1024):
                    total += len(chunk)
                    if total > MAX_IMAGE_BYTES:
                        raise RuntimeError(f"Image exceeds {MAX_IMAGE_BYTES // (1024 * 1024)} MB limit")
                    chunks.append(chunk)
                raw = b"".join(chunks)
                break
        else:
            raise RuntimeError("Too many redirects")

    if "jpeg" in content_type or "jpg" in content_type:
        ext = "jpg"
    elif "webp" in content_type:
        ext = "webp"
    elif "png" in content_type:
        ext = "png"
    else:
        path_ext = Path(urlparse(current).path).suffix.lstrip(".").lower()
        ext = path_ext if path_ext in {"png", "jpg", "jpeg", "webp"} else "png"

    return base64.b64encode(raw).decode("ascii"), ext


async def execute_in_foundry(action: str, payload: dict[str, Any], timeout: float = 25.0) -> Any:
    """Enqueue an action for the Foundry VTT GM browser client and await its result."""
    cmd_id = str(uuid.uuid4())
    loop = asyncio.get_running_loop()
    fut: asyncio.Future[Any] = loop.create_future()
    PENDING_RESULTS[cmd_id] = fut

    cmd = {
        "id": cmd_id,
        "action": action,
        "payload": payload,
        "readOnly": action in READ_ONLY_ACTIONS,
        "expiresAt": time.time() + timeout,
    }
    PENDING_COMMANDS.append(cmd)
    if COMMAND_EVENT is not None:
        COMMAND_EVENT.set()

    try:
        return await asyncio.wait_for(fut, timeout=timeout)
    except asyncio.TimeoutError:
        PENDING_RESULTS.pop(cmd_id, None)
        was_dispatched = cmd_id in DISPATCHED_COMMANDS
        # Never let a timed-out command execute later when a GM reconnects.
        if cmd in PENDING_COMMANDS:
            PENDING_COMMANDS.remove(cmd)
        if was_dispatched:
            return {
                "error": (
                    f"Foundry received '{action}' but did not respond within {int(timeout)}s. "
                    "The action may still have completed; inspect world state before retrying."
                )
            }
        return {
            "error": (
                "No Foundry GM client picked up the command. Verify a GM is logged into the active world "
                "with the AI Companion module enabled and a matching bridge token."
            )
        }
    finally:
        DISPATCHED_COMMANDS.discard(cmd_id)


# --- Foundry Bridge HTTP Handlers (Port 3000) ---
def _bridge_authorized(request: web.Request) -> bool:
    if not BRIDGE_TOKEN:
        return True
    supplied = request.headers.get("X-Bridge-Token", "")
    return bool(supplied) and secrets.compare_digest(supplied, BRIDGE_TOKEN)


@web.middleware
async def bridge_cors_middleware(request: web.Request, handler: Any) -> web.StreamResponse:
    cors = _bridge_cors_headers(request)
    try:
        resp = await handler(request)
    except web.HTTPException as exc:
        exc.headers.update(cors)
        raise
    resp.headers.update(cors)
    return resp


def _bridge_unauthorized() -> web.Response:
    return web.json_response({"error": "unauthorized"}, status=401)


def _drain_commands(max_items: int) -> list[dict[str, Any]]:
    """Pop up to `max_items` unexpired commands and mark them dispatched."""
    now = time.time()
    batch: list[dict[str, Any]] = []
    while PENDING_COMMANDS and len(batch) < max_items:
        cmd = PENDING_COMMANDS.pop(0)
        if cmd.get("expiresAt", now + 1) <= now:
            continue
        DISPATCHED_COMMANDS.add(cmd["id"])
        batch.append(cmd)
    if not PENDING_COMMANDS and COMMAND_EVENT is not None:
        COMMAND_EVENT.clear()
    return batch


async def handle_bridge_options(request: web.Request) -> web.Response:
    return web.Response(status=204)


async def handle_bridge_poll(request: web.Request) -> web.Response:
    """Long-poll endpoint for the Foundry GM module. `?batch=1` returns up to BRIDGE_BATCH_SIZE commands."""
    global COMMAND_EVENT
    if not _bridge_authorized(request):
        return _bridge_unauthorized()
    if COMMAND_EVENT is None:
        COMMAND_EVENT = asyncio.Event()

    batch_mode = request.query.get("batch") == "1"
    max_items = BRIDGE_BATCH_SIZE if batch_mode else 1

    def respond(cmds: list[dict[str, Any]]) -> web.Response:
        if batch_mode:
            return web.json_response({"commands": cmds})
        return web.json_response({"command": cmds[0] if cmds else None})

    cmds = _drain_commands(max_items)
    if cmds:
        return respond(cmds)

    try:
        await asyncio.wait_for(COMMAND_EVENT.wait(), timeout=15.0)
    except asyncio.TimeoutError:
        return respond([])

    return respond(_drain_commands(max_items))


async def handle_bridge_result(request: web.Request) -> web.Response:
    """Endpoint where Foundry VTT posts back execution results."""
    if not _bridge_authorized(request):
        return _bridge_unauthorized()
    try:
        data = await request.json()
    except (json.JSONDecodeError, aiohttp.ContentTypeError):
        return web.json_response({"error": "invalid JSON"}, status=400)
    cmd_id = data.get("id")
    fut = PENDING_RESULTS.pop(cmd_id, None)
    if fut and not fut.done():
        if data.get("error"):
            fut.set_result({"error": data["error"]})
        else:
            fut.set_result(data.get("result", {"status": "ok"}))
    return web.json_response({"ok": True})


async def handle_bridge_health(request: web.Request) -> web.Response:
    if not _bridge_authorized(request):
        return _bridge_unauthorized()
    return web.json_response(
        {"status": "ok", "queued": len(PENDING_COMMANDS), "pending": len(PENDING_RESULTS)},
    )


@asynccontextmanager
async def lifespan(app: Any):
    """Run the internal Foundry bridge HTTP server on the active Uvicorn event loop."""
    global COMMAND_EVENT
    COMMAND_EVENT = asyncio.Event()

    bridge_app = web.Application(
        client_max_size=20 * 1024 * 1024,
        middlewares=[bridge_cors_middleware],
    )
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


# --- MCP Server, Reference Resources & Foundry VTT Tools ---
mcp = MCPServer(
    "foundry-vtt",
    instructions=(
        "Control and inspect the active Foundry VTT world (D&D 5e). "
        "Call get_reference(topic) when constructing complex D&D 5e statblocks, factions, or scene elements."
    ),
    lifespan=lifespan,
)


def prune_payload(val: Any) -> Any:
    """Recursively strip None and empty-string dict entries to minimize runtime token payloads."""
    if isinstance(val, dict):
        cleaned: dict[str, Any] = {}
        for k, v in val.items():
            if v is None or v == "":
                continue
            pv = prune_payload(v)
            if pv is None or pv == "":
                continue
            cleaned[k] = pv
        return cleaned
    if isinstance(val, list):
        return [prune_payload(item) for item in val]
    return val


def to_tool_result(data: Any) -> CallToolResult:
    """Serialize pruned responses as compact JSON TextContent; `{"error": ...}` payloads set isError=True."""
    compact = prune_payload(data)
    is_error = isinstance(compact, dict) and bool(compact.get("error"))
    return CallToolResult(
        content=[TextContent(type="text", text=json.dumps(compact, separators=(",", ":")))],
        isError=is_error,
    )


def _hints(**hints: bool) -> ToolAnnotations:
    """Build ToolAnnotations from camelCase wire names, emitting only non-default hints to save tokens.
    Spec defaults: readOnlyHint=False, destructiveHint=True, idempotentHint=False, openWorldHint=True.
    """
    return ToolAnnotations.model_validate(hints)


# Annotation presets (see MCP spec "Tool Annotations").
READ_ONLY = _hints(readOnlyHint=True, openWorldHint=False)
# Additive writes: create new documents/messages; repeated calls create duplicates.
ADDITIVE = _hints(destructiveHint=False, openWorldHint=False)
ADDITIVE_FETCH = _hints(destructiveHint=False)
# Field patches that overwrite values in place; repeating the same call has no extra effect.
PATCH = _hints(destructiveHint=False, idempotentHint=True, openWorldHint=False)
PATCH_FETCH = _hints(destructiveHint=False, idempotentHint=True)
# Can overwrite content or delete documents.
DESTRUCTIVE = _hints(openWorldHint=False)
DESTRUCTIVE_IDEMPOTENT = _hints(idempotentHint=True, openWorldHint=False)
DESTRUCTIVE_FETCH = _hints(destructiveHint=True)


@mcp.resource("foundry://reference/dnd5e-schemas")
def reference_dnd5e_schemas() -> str:
    """D&D 5e dot-paths, item specs, compendium ownership, and faction-standing schema reference."""
    return (
        "# Foundry VTT D&D 5e Schema Reference\n\n"
        "## Common Actor Dot-Paths (`update_actor`)\n"
        "- Core: `name`, `system.abilities.<str|dex|con|int|wis|cha>.value`\n"
        "- Combat: `system.attributes.hp.value`, `system.attributes.hp.max`, `system.attributes.hp.temp`, `system.attributes.ac.flat`, `system.attributes.movement.walk`\n"
        "- Details: `system.currency.<pp|gp|ep|sp|cp>`, `system.details.xp.value`, `system.details.cr`, `system.details.biography.value`\n\n"
        "## Item Specs (`create_item`, `update_actor_items`, `update_compendium_entries`)\n"
        "- Add spec: `{'name': 'Longsword', 'type': 'weapon'|'equipment'|'consumable'|'feat'|'spell'|'loot', 'system': {'damage': '1d8+2', 'properties': 'versatile,magical'}}`\n"
        "- Patch spec (`items_to_update`): `{'query': 'ID or Name', 'quantity': 2, 'quantity_delta': -1, 'equipped': True, 'attuned': True, 'prepared': True, 'new_name': '...', 'remove_if_zero': True, 'system': {...}}`\n\n"
        "## Faction Schema (`upsert_faction`)\n"
        "- `ranks`: `[{'name': str, 'minScore': int, 'description': str, 'icon': str}]` (supports 0 and negative thresholds; `renown` alias also accepted).\n"
        "- `options`: `{'pack_label': str, 'identifier': str, 'kind': 'faction', 'summary': str, 'description': '<p>...</p>', 'img': str, 'folder_name': str, 'color': '#c7a600', 'progress_max': 50, 'cap': int|None}`.\n\n"
        "## Compendium Ownership (`manage_compendium_pack`)\n"
        "- Roles: `PLAYER`, `TRUSTED`, `ASSISTANT`, `GAMEMASTER` (or `DEFAULT`/`ALL`).\n"
        "- Levels: `NONE`, `LIMITED`, `OBSERVER`, `OWNER`, `INHERIT`.\n"
    )


@mcp.resource("foundry://reference/scene-elements")
def reference_scene_elements() -> str:
    """Scene grid types, wall presets, ambient lights, notes, drawings, tiles, and token patch fields."""
    return (
        "# Foundry VTT Scene & Canvas Element Reference\n\n"
        "## Grid & Lighting (`create_scene`, `update_scene`)\n"
        "- `grid`: `{'type': 'square'|'gridless'|'hex_odd_r'|'hex_even_r'|'hex_odd_q'|'hex_even_q', 'size': 100, 'distance': 5, 'units': 'ft', 'color': '#000000', 'alpha': 0.2, 'thickness': 1, 'offset_x': 0, 'offset_y': 0}`\n"
        "- `lighting`: `{'darkness': 0.0..1.0, 'token_vision': True, 'fog_exploration': True, 'global_light': False, 'reset_fog': False}`\n\n"
        "## Canvas Elements (`create_scene.elements`, `update_scene_elements`)\n"
        "- `walls`: `{'c': [x1, y1, x2, y2], 'preset': 'wall'|'door'|'open_door'|'locked_door'|'secret_door'|'window'|'terrain'|'invisible'|'ethereal'|'one_way_left'|'one_way_right', 'door_state': 'closed'|'open'|'locked'}` (include `'id'` on update).\n"
        "- `lights`: `{'x': int, 'y': int, 'bright': 20, 'dim': 40, 'color': '#ff9933', 'alpha': 0.5, 'angle': 360, 'rotation': 0, 'walls': True, 'vision': False, 'hidden': False, 'negative': False, 'animation_type': 'torch'|'pulse'|'fog'|'sunburst'|'ghost'|'fairy', 'animation_speed': 5, 'animation_intensity': 5}` (include `'id'` on update).\n"
        "- `notes`: `{'x': int, 'y': int, 'journal': 'Name or ID', 'page': 'Title or ID', 'label': str, 'icon': 'icons/svg/book.svg', 'icon_size': 40, 'text_color': '#ffffff', 'global': False}` (include `'id'` or `'query'` on update).\n"
        "- `drawings`: `{'x': int, 'y': int, 'width': 200, 'height': 80, 'shape_type': 'rectangle'|'ellipse'|'polygon', 'points': [...], 'text': str, 'font_size': 32, 'text_color': '#ffffff', 'stroke_color': '#ffffff', 'fill_color': '#000000', 'fill_alpha': 0.25, 'hidden': False}`.\n"
        "- `tiles`: `{'src': 'path/to/tile.webp', 'x': int, 'y': int, 'width': 200, 'height': 200, 'elevation': 0, 'overhead': False, 'rotation': 0, 'alpha': 1.0, 'hidden': False}`.\n"
        "- `tokens` (update): `{'query': 'Name, ID, or * for all', 'cell': 'H10', 'x': int, 'y': int, 'elevation': 0, 'rotation': 0, 'width': 1, 'height': 1, 'hidden': False, 'disposition': -1|0|1, 'display_name': 'none'|'control'|'owner_hover'|'hover'|'owner'|'always', 'display_bars': ..., 'new_name': str}`.\n\n"
        "## Smart Token Placement (`analyze_scene_layout`, `capture_scene_snapshot`, `spawn_tokens`)\n"
        "- Call `analyze_scene_layout()` first to discover playable bounds (`gridRange` like `A1:T15`), wall-bounded rooms (`R1`, `R2`, ...), Foundry Regions, named scene Tiles (boats/roofs/bridges), doors, lighting, and an ASCII grid map (`a-z` = regions).\n"
        "- For open/wall-less maps without regions, call `capture_scene_snapshot()` to view the chessboard-labeled grid (`A1`, `B2`, ...) and read exact cell coordinates directly, or zoom in with `region={'cell_range': 'G8:M13'}`.\n"
        "- Each `spawn_tokens` entry supports: `{'actor': 'Name/ID', 'count': 1, 'cell': 'H10', 'cells': ['H10','I10'], 'cell_range': 'H9:K11', 'region': 'Region Name/ID', 'avoid_regions': ['Water'], 'on_tile': 'Tile Label', 'room': 'R1 or label', 'near': 'Token/Region/Tile/Note/Room/Cell/quadrant', 'x': int, 'y': int, 'distance_ft': 20, 'min_distance_ft': 10, 'max_distance_ft': 40, 'formation': 'cluster'|'spread'|'line'|'ring'|'flank', 'same_room': True, 'require_los': False, 'lighting': 'any'|'lit'|'dark', 'avoid_walls': True, 'avoid_overlap': True, 'snap_to_grid': True, 'token_img': 'path.webp', 'fa_token': 'goblin archer', 'fa_folder': str, 'update_actor_token': False, 'hidden': False, 'name': str}`.\n"
    )


@mcp.prompt()
def prep_encounter(journal_name: str, party_level: int = 3, party_size: int = 4) -> str:
    """Build a combat encounter on the viewed scene from a Foundry journal entry."""
    return (
        f"Prepare a D&D 5e encounter for {party_size} level-{party_level} characters.\n"
        f"1. Call read_journal(journal_name_or_id='{journal_name}') and identify the creatures and setting.\n"
        "2. Use search_compendium to find matching Actor statblocks; import_from_compendium any that are missing.\n"
        "3. Call analyze_scene_layout() to inspect rooms, regions, named tiles, walls, notes, and tokens. If the map lacks walls/regions, call capture_scene_snapshot() to read the chessboard grid (`A1`, `H10`, ...).\n"
        "4. Call spawn_tokens using `region`/`avoid_regions`/`on_tile`/`cell`/`cell_range`/`room`/`near`/`formation` at sensible open grid positions (hidden=True), then verify placement if needed.\n"
        "5. Call manage_combat(action='create_encounter') with the spawned token names.\n"
        "Summarize the encounter difficulty and token placements. Ask before revealing hidden tokens."
    )


@mcp.prompt()
def session_recap(session_notes: str, journal_name: str = "Session Recaps") -> str:
    """Turn raw session notes into a formatted recap journal page."""
    return (
        "Write a concise, player-facing session recap from these notes:\n\n"
        f"{session_notes}\n\n"
        "Use short HTML sections (<h2>, <p>, <ul>) covering key events, NPCs met, loot, and open threads. "
        f"Save it with create_or_update_journal(journal_name='{journal_name}', page_title='<session date or title>', html_content=...)."
    )


@mcp.tool(annotations=READ_ONLY)
async def get_reference(
    topic: Literal["dnd5e_schemas", "scene_elements"],
) -> CallToolResult:
    """Fetch Foundry D&D 5e dot-paths/item/faction schemas (`dnd5e_schemas`) or scene grid/wall/light/element specs (`scene_elements`) on demand."""
    text = (
        reference_dnd5e_schemas()
        if topic == "dnd5e_schemas"
        else reference_scene_elements()
    )
    return CallToolResult(content=[TextContent(type="text", text=text)])


@mcp.tool(annotations=READ_ONLY)
async def get_combat_tracker() -> CallToolResult:
    """Get the active combat encounter (round, turn, initiative order, and combatant HP)."""
    return to_tool_result(await execute_in_foundry("get_combat_tracker", {}))


@mcp.tool(annotations=DESTRUCTIVE)
async def manage_combat(
    action: Literal[
        "create_encounter",
        "add_combatants",
        "roll_npc",
        "start_combat",
        "next_turn",
        "end_combat",
    ],
    combatant_queries: list[str] | None = None,
    roll_npc_initiative: bool = True,
    scene_name_or_id: str = "",
) -> CallToolResult:
    """Create, advance, or end a combat encounter on the viewed (or specified) scene (`combatant_queries` filters token names/IDs; empty adds all scene tokens on `create_encounter`)."""
    return to_tool_result(
        await execute_in_foundry(
            "manage_combat",
            {
                "combat_action": action,
                "queries": combatant_queries or [],
                "roll_npc": roll_npc_initiative,
                "scene_query": scene_name_or_id,
            },
        )
    )


@mcp.tool(annotations=READ_ONLY)
async def list_actors(
    actor_type: str = "",
    query: str = "",
    folder_name: str = "",
    limit: int = 50,
) -> CallToolResult:
    """List world actors (`id`, `name`, `type`, `hp`, `ac`), optionally filtered by `actor_type`, `query`, `folder_name`, and `limit` (1–200)."""
    return to_tool_result(
        await execute_in_foundry(
            "list_actors",
            {"type": actor_type, "query": query, "folder": folder_name, "limit": limit},
        )
    )


@mcp.tool(annotations=READ_ONLY)
async def get_actor_details(
    actor_name_or_id: str,
    include: list[Literal["biography", "items_detail", "raw_system"]] | None = None,
) -> CallToolResult:
    """Get a projected statblock (HP, AC, abilities, proficient saves/skills, traits, spells, items) for an actor. Pass `include` for `'biography'`, `'items_detail'`, or `'raw_system'`."""
    return to_tool_result(
        await execute_in_foundry(
            "get_actor_details",
            {"query": actor_name_or_id, "include": include or []},
        )
    )


@mcp.tool(annotations=ADDITIVE)
async def create_actor(
    name: str,
    actor_type: str = "npc",
    system_data: dict[str, Any] | None = None,
    items: list[dict[str, Any]] | None = None,
    folder_name: str = "",
) -> CallToolResult:
    """Create a world actor (`npc` or `character`) with optional D&D 5e `system_data`, embedded `items`, and sidebar `folder_name`."""
    return to_tool_result(
        await execute_in_foundry(
            "create_actor",
            {
                "name": name,
                "type": actor_type,
                "system": system_data or {},
                "items": items or [],
                "folder": folder_name,
            },
            timeout=30.0,
        )
    )


@mcp.tool(annotations=PATCH)
async def update_actor(
    actor_name_or_id: str,
    updates: dict[str, Any],
) -> CallToolResult:
    """Patch actor fields via dot-paths (e.g. `'system.attributes.hp.max'`, `'system.abilities.str.value'`). Use `update_actor_items` for inventory and `set_actor_portrait` for art."""
    return to_tool_result(
        await execute_in_foundry(
            "update_actor",
            {"query": actor_name_or_id, "updates": updates},
        )
    )


@mcp.tool(annotations=PATCH_FETCH)
async def set_actor_portrait(
    actor_name_or_id: str,
    image_url: str,
    image_filename: str = "",
    update_token_image: bool = True,
) -> CallToolResult:
    """Set an actor's portrait (and prototype/viewed-scene token art when `update_token_image=True`) from an HTTP(S) URL or Foundry asset path."""
    image_source = image_url.strip()
    if not image_source:
        return to_tool_result({"error": "image_url cannot be empty."})

    resolved_b64 = ""
    resolved_path = ""
    resolved_filename = image_filename

    if image_source.lower().startswith(("http://", "https://")):
        try:
            resolved_b64, ext = await fetch_image_as_base64(image_source)
            if not resolved_filename:
                slug = "".join(c if c.isalnum() else "-" for c in actor_name_or_id.lower()).strip("-")
                resolved_filename = f"{slug or 'actor'}-{int(time.time())}.{ext}"
        except Exception as exc:
            return to_tool_result({"error": f"Failed to fetch image_url: {exc}"})
    else:
        resolved_path = image_source

    return to_tool_result(
        await execute_in_foundry(
            "set_actor_portrait",
            {
                "query": actor_name_or_id,
                "image_base64": resolved_b64,
                "image_path": resolved_path,
                "image_filename": resolved_filename,
                "update_token_image": update_token_image,
            },
            timeout=35.0,
        )
    )


@mcp.tool(annotations=PATCH)
async def update_token_hp(token_name_or_id: str, new_hp: int) -> CallToolResult:
    """Set current hit points (`system.attributes.hp.value`) on a placed scene token or world actor."""
    return to_tool_result(
        await execute_in_foundry(
            "update_token_hp",
            {"query": token_name_or_id, "hp": new_hp},
        )
    )


@mcp.tool(annotations=DESTRUCTIVE)
async def update_actor_items(
    actor_name_or_id: str,
    items_to_add: list[dict[str, Any]] | None = None,
    items_to_update: list[dict[str, Any]] | None = None,
    items_to_remove: list[str] | None = None,
    delete_all_matches: bool = False,
    auto_remove_empty: bool = False,
) -> CallToolResult:
    """Batch-add, patch (`query`, `quantity`, `quantity_delta`, `equipped`, `attuned`, `prepared`, `system`), or remove embedded items/spells/features on an actor."""
    return to_tool_result(
        await execute_in_foundry(
            "update_actor_items",
            {
                "actor_query": actor_name_or_id,
                "items_to_add": items_to_add or [],
                "items_to_update": items_to_update or [],
                "items_to_remove": items_to_remove or [],
                "delete_all_matches": delete_all_matches,
                "auto_remove_empty": auto_remove_empty,
            },
            timeout=30.0,
        )
    )


@mcp.tool(annotations=ADDITIVE)
async def create_item(
    name: str,
    item_type: str = "equipment",
    system_data: dict[str, Any] | None = None,
    target_actor_name_or_id: str = "",
    folder_name: str = "",
) -> CallToolResult:
    """Create a D&D 5e item (`weapon`, `equipment`, `consumable`, `spell`, `feat`, `loot`) in the Items sidebar, or on an actor when `target_actor_name_or_id` is set."""
    return to_tool_result(
        await execute_in_foundry(
            "create_item",
            {
                "name": name,
                "type": item_type,
                "system": system_data or {},
                "actor_query": target_actor_name_or_id,
                "folder": folder_name,
            },
        )
    )


@mcp.tool(annotations=PATCH)
async def upsert_faction(
    name: str,
    pack_id: str = "",
    ranks: list[dict[str, Any]] | None = None,
    member_ids: list[str] | None = None,
    options: dict[str, Any] | None = None,
) -> CallToolResult:
    """Create or update a D&D 5e `faction` Actor in the world (`pack_id=''`) or an Actor compendium (`pack_id='world.factions'`).
    - `ranks`: `[{'name': str, 'minScore': int, 'description': str, 'icon': str}]` (supports negative/0 scores).
    - `options`: Optional `pack_label`, `identifier`, `kind`, `summary`, `description`, `img`, `folder_name`, `color`, `progress_max`, `cap`.
    """
    opts = options or {}
    resolved_ranks: Any = ranks if ranks is not None else opts.get("ranks")
    if isinstance(resolved_ranks, str):
        if resolved_ranks.strip():
            try:
                resolved_ranks = json.loads(resolved_ranks)
            except json.JSONDecodeError as exc:
                return to_tool_result({"error": f"Invalid ranks JSON: {exc}"})
        else:
            resolved_ranks = []

    raw_members = member_ids if member_ids is not None else opts.get("member_ids")
    resolved_members: list[str] = []
    if isinstance(raw_members, list):
        resolved_members = [str(m).strip() for m in raw_members if str(m).strip()]
    elif isinstance(raw_members, str) and raw_members.strip():
        resolved_members = [p.strip() for p in raw_members.split(",") if p.strip()]

    return to_tool_result(
        await execute_in_foundry(
            "upsert_faction",
            {
                "pack_id": pack_id,
                "pack_label": opts.get("pack_label", ""),
                "name": name,
                "identifier": opts.get("identifier", ""),
                "kind": opts.get("kind", "faction"),
                "summary": opts.get("summary", ""),
                "description": opts.get("description", ""),
                "img": opts.get("img", "systems/dnd5e/icons/svg/actors/faction.svg"),
                "folder_name": opts.get("folder_name", ""),
                "color": opts.get("color", "#c7a600"),
                "progress_max": opts.get("progress_max", opts.get("progressMax", 50)),
                "cap": opts.get("cap"),
                "ranks": resolved_ranks if resolved_ranks is not None else [],
                "member_ids": resolved_members,
            },
            timeout=35.0,
        )
    )


@mcp.tool(annotations=READ_ONLY)
async def list_compendiums(
    document_type: str = "",
    package_type: Literal["", "world", "system", "module"] = "",
) -> CallToolResult:
    """List installed compendium packs, optionally filtered by `document_type` ('Actor', 'Item', 'JournalEntry', 'RollTable', 'Scene') or `package_type`."""
    return to_tool_result(
        await execute_in_foundry(
            "list_compendiums",
            {"doc_type": document_type, "package_type": package_type},
        )
    )


@mcp.tool(annotations=DESTRUCTIVE)
async def manage_compendium_pack(
    action: Literal["create", "update", "delete"],
    pack_id_or_label: str,
    document_type: str = "Item",
    slug: str = "",
    locked: bool | None = None,
    folder_name: str = "",
    clear_folder: bool = False,
    ownership: dict[str, str] | None = None,
) -> CallToolResult:
    """Create, configure (`locked`, `folder_name`, `ownership`), or delete a world compendium pack. Unlock (`locked=False`) before deleting or editing entries."""
    payload: dict[str, Any] = {
        "action": action,
        "pack_id_or_label": pack_id_or_label,
        "doc_type": document_type,
        "slug": slug,
        "folder": folder_name,
        "clear_folder": clear_folder,
        "ownership": ownership or {},
    }
    if locked is not None:
        payload["locked"] = locked
    return to_tool_result(
        await execute_in_foundry("manage_compendium_pack", payload, timeout=30.0)
    )


@mcp.tool(annotations=DESTRUCTIVE)
async def update_compendium_entries(
    pack_id: str,
    documents_to_add: list[dict[str, Any]] | None = None,
    world_documents_to_export: list[str] | None = None,
    documents_to_update: list[dict[str, Any]] | None = None,
    documents_to_remove: list[str] | None = None,
    delete_all_matches: bool = False,
) -> CallToolResult:
    """Batch-create, export world docs into, patch (`query`, `new_name`, `system`, `updates`), or remove entries inside an unlocked compendium pack."""
    return to_tool_result(
        await execute_in_foundry(
            "update_compendium_entries",
            {
                "pack_id": pack_id,
                "documents_to_add": documents_to_add or [],
                "world_documents_to_export": world_documents_to_export or [],
                "documents_to_update": documents_to_update or [],
                "documents_to_remove": documents_to_remove or [],
                "delete_all_matches": delete_all_matches,
            },
            timeout=35.0,
        )
    )


@mcp.tool(annotations=READ_ONLY)
async def search_compendium(
    query: str,
    document_type: str = "",
    pack_id: str = "",
    limit: int = 15,
) -> CallToolResult:
    """Search compendium entries by name, optional `document_type` ('Actor', 'Item', etc.), and optional `pack_id`."""
    return to_tool_result(
        await execute_in_foundry(
            "search_compendium",
            {
                "query": query,
                "doc_type": document_type,
                "pack_id": pack_id,
                "limit": limit,
            },
        )
    )


@mcp.tool(annotations=ADDITIVE)
async def import_from_compendium(
    pack_id: str,
    document_id: str,
    target_actor_name_or_id: str = "",
) -> CallToolResult:
    """Import a compendium document into the world sidebar, or onto an actor when `target_actor_name_or_id` is provided."""
    return to_tool_result(
        await execute_in_foundry(
            "import_from_compendium",
            {
                "pack_id": pack_id,
                "document_id": document_id,
                "actor_query": target_actor_name_or_id,
            },
        )
    )


@mcp.tool(annotations=READ_ONLY)
async def list_journals(
    query: str = "",
    folder_name: str = "",
    include_pages: bool = False,
) -> CallToolResult:
    """List world journals (`id`, `name`, `pageCount`). Set `include_pages=True` or pass `query` to include page titles and IDs."""
    return to_tool_result(
        await execute_in_foundry(
            "list_journals",
            {"query": query, "folder": folder_name, "include_pages": include_pages},
        )
    )


@mcp.tool(annotations=READ_ONLY)
async def read_journal(
    journal_name_or_id: str,
    page_name_or_id: str = "",
    include_html: bool = False,
    max_chars: int = 8000,
) -> CallToolResult:
    """Read plain-text content of a journal (or a single `page_name_or_id`), capped at `max_chars` (`include_html=True` preserves raw HTML)."""
    return to_tool_result(
        await execute_in_foundry(
            "read_journal",
            {
                "query": journal_name_or_id,
                "page_query": page_name_or_id,
                "include_html": include_html,
                "max_chars": max_chars,
            },
        )
    )


@mcp.tool(annotations=DESTRUCTIVE_IDEMPOTENT)
async def create_or_update_journal(
    journal_name: str,
    page_title: str,
    html_content: str,
    folder_name: str = "",
) -> CallToolResult:
    """Create or update a journal entry page with formatted HTML content."""
    return to_tool_result(
        await execute_in_foundry(
            "create_or_update_journal",
            {
                "journal_name": journal_name,
                "page_title": page_title,
                "content": html_content,
                "folder": folder_name,
            },
        )
    )


@mcp.tool(annotations=ADDITIVE)
async def create_and_roll_table(
    name: str,
    entries: list[str],
    formula: str = "",
    roll_now: bool = True,
    description: str = "",
) -> CallToolResult:
    """Create a RollTable from text `entries` and optionally roll it to chat immediately."""
    return to_tool_result(
        await execute_in_foundry(
            "create_and_roll_table",
            {
                "name": name,
                "entries": entries,
                "formula": formula,
                "roll_now": roll_now,
                "description": description,
            },
        )
    )


@mcp.tool(annotations=ADDITIVE)
async def roll_dice(
    formula: str,
    flavor: str = "",
    whisper_gm: bool = False,
) -> CallToolResult:
    """Roll a dice formula (e.g. '1d20+5', '4d6kh3') in Foundry chat and return total/breakdown."""
    return to_tool_result(
        await execute_in_foundry(
            "roll_dice",
            {"formula": formula, "flavor": flavor, "whisper_gm": whisper_gm},
        )
    )


@mcp.tool(annotations=ADDITIVE)
async def send_chat_message(
    content: str,
    speaker: str = "Game Master",
    whisper_gm: bool = False,
) -> CallToolResult:
    """Post an HTML or plain-text message to Foundry chat."""
    return to_tool_result(
        await execute_in_foundry(
            "send_chat_message",
            {"content": content, "speaker": speaker, "whisper_gm": whisper_gm},
        )
    )


async def _resolve_map_image(image_url: str, label_hint: str) -> tuple[str, str, str, str | None]:
    """Resolve an HTTP(S) battlemap URL or internal Foundry asset path into (base64, path, filename, error)."""
    source = (image_url or "").strip()
    if not source:
        return "", "", "", None
    if source.lower().startswith(("http://", "https://")):
        try:
            b64, ext = await fetch_image_as_base64(source)
            slug = "".join(c if c.isalnum() else "-" for c in label_hint.lower()).strip("-")
            filename = f"{slug or 'scene'}-{int(time.time())}.{ext}"
            return b64, "", filename, None
        except Exception as exc:
            return "", "", "", f"Failed to fetch background_url: {exc}"
    return "", source, "", None


@mcp.tool(annotations=READ_ONLY)
async def list_scenes(
    folder_name: str = "",
    navigation_only: bool = False,
) -> CallToolResult:
    """List world scenes with dimensions, grid, darkness, active/viewed status, and element counts."""
    return to_tool_result(
        await execute_in_foundry(
            "list_scenes",
            {"folder": folder_name, "navigation_only": navigation_only},
        )
    )


@mcp.tool(annotations=READ_ONLY)
async def get_scene(
    scene_name_or_id: str = "",
    include: list[
        Literal["tokens", "walls", "lights", "notes", "drawings", "tiles", "regions", "all"]
    ]
    | None = None,
) -> CallToolResult:
    """Inspect a scene (viewed scene if empty, falling back to active). Returns summary + tokens/notes/regions by default, or specific element arrays via `include` (e.g. `['walls', 'regions']` or `['all']`)."""
    return to_tool_result(
        await execute_in_foundry(
            "get_scene",
            {"query": scene_name_or_id, "include": include or []},
        )
    )


@mcp.tool(annotations=READ_ONLY)
async def analyze_scene_layout(
    scene_name_or_id: str = "",
    include_ascii_map: bool = True,
    max_rooms: int = 20,
) -> CallToolResult:
    """Analyze a scene (viewed if empty): playable bounds (`gridRange` like `A1:T15`), rooms, Foundry Regions, named Tiles (boats/roofs/bridges), doors, lighting, open spots, and an optional ASCII map for token placement."""
    return to_tool_result(
        await execute_in_foundry(
            "analyze_scene_layout",
            {
                "query": scene_name_or_id,
                "include_ascii_map": include_ascii_map,
                "max_rooms": max_rooms,
            },
        )
    )


@mcp.tool(annotations=READ_ONLY)
async def search_fa_tokens(
    query: str = "",
    size: str = "",
    folder: str = "",
    limit: int = 15,
    refresh: bool = False,
) -> CallToolResult:
    """Search Forgotten Adventures (FA Nexus / local token folders) token art by keyword and optional size (`tiny`|`small`|`medium`|`large`|`huge`|`gargantuan`). Pass returned `path` to `spawn_tokens` (`token_img`)."""
    return to_tool_result(
        await execute_in_foundry(
            "search_fa_tokens",
            {
                "query": query,
                "size": size,
                "folder": folder,
                "limit": limit,
                "refresh": refresh,
            },
            timeout=30.0,
        )
    )


@mcp.tool(annotations=ADDITIVE)
async def spawn_tokens(
    spawns: list[dict[str, Any]],
    scene_name_or_id: str = "",
) -> CallToolResult:
    """Spawn tokens onto a scene (viewed if empty) with grid-snapping, wall/region/overlap avoidance, and optional FA art.
    Each entry: `{'actor': 'Name/ID', 'count': 1, 'cell': 'H10', 'cells': ['H10','I10'], 'cell_range': 'H9:K11', 'region': 'Name/ID', 'avoid_regions': ['Water'], 'on_tile': 'Boat', 'room': 'R1/label', 'near': 'Token/Region/Tile/Cell/quadrant', 'x': int, 'y': int, 'distance_ft': int, 'formation': 'cluster'|'spread'|'line'|'ring'|'flank', 'fa_token': 'goblin', 'hidden': False}`.
    """
    return to_tool_result(
        await execute_in_foundry(
            "spawn_tokens",
            {"spawns": spawns, "scene_query": scene_name_or_id},
            timeout=40.0,
        )
    )


@mcp.tool(annotations=ADDITIVE_FETCH)
async def create_scene(
    name: str,
    background_url: str = "",
    width: int = 0,
    height: int = 0,
    grid: dict[str, Any] | None = None,
    lighting: dict[str, Any] | None = None,
    options: dict[str, Any] | None = None,
    elements: dict[str, list[dict[str, Any]]] | None = None,
) -> CallToolResult:
    """Create a scene with optional battlemap (`background_url` HTTP URL or Foundry path; `width`/`height` 0 auto-detects dimensions).
    - `grid`: `{'type': 'square'|'gridless'|'hex_odd_r'|..., 'size': 100, 'distance': 5, 'units': 'ft', 'offset_x': 0, 'offset_y': 0}`
    - `lighting`: `{'darkness': 0.0..1.0, 'token_vision': True, 'fog_exploration': True, 'global_light': False}`
    - `options`: `{'activate', 'view', 'navigation', 'padding', 'background_color', 'folder_name', 'playlist_name', 'journal_name'}`
    """
    b64, bg_path, auto_fname, err = await _resolve_map_image(background_url, name)
    if err:
        return to_tool_result({"error": err})

    g = grid or {}
    lt = lighting or {}
    opts = options or {}
    el = elements or {}

    return to_tool_result(
        await execute_in_foundry(
            "create_scene",
            {
                "name": name,
                "width": width,
                "height": height,
                "background_base64": b64,
                "background_path": bg_path,
                "background_filename": opts.get("background_filename", "") or auto_fname,
                "background_color": opts.get("background_color", "#000000"),
                "padding": opts.get("padding", 0.25),
                "grid_type": g.get("type", "square"),
                "grid_size": g.get("size", 100),
                "grid_distance": g.get("distance", 5.0),
                "grid_units": g.get("units", "ft"),
                "grid_color": g.get("color", "#000000"),
                "grid_alpha": g.get("alpha", 0.2),
                "background_offset_x": g.get("offset_x", opts.get("background_offset_x", 0)),
                "background_offset_y": g.get("offset_y", opts.get("background_offset_y", 0)),
                "token_vision": lt.get("token_vision", True),
                "fog_exploration": lt.get("fog_exploration", True),
                "global_light": lt.get("global_light", False),
                "darkness": lt.get("darkness", 0.0),
                "navigation": opts.get("navigation", True),
                "activate": opts.get("activate", False),
                "view": opts.get("view", False),
                "folder": opts.get("folder_name", opts.get("folder", "")),
                "playlist_name": opts.get("playlist_name", ""),
                "journal_name": opts.get("journal_name", ""),
                "walls": el.get("walls", []),
                "lights": el.get("lights", []),
                "notes": el.get("notes", []),
            },
            timeout=35.0,
        )
    )


@mcp.tool(annotations=DESTRUCTIVE_FETCH)
async def update_scene(
    scene_name_or_id: str = "",
    background_url: str = "",
    grid: dict[str, Any] | None = None,
    lighting: dict[str, Any] | None = None,
    options: dict[str, Any] | None = None,
    updates: dict[str, Any] | None = None,
) -> CallToolResult:
    """Update scene map, grid, lighting, audio, or view/active state (defaults to viewed scene).
    - `grid`: `{'type', 'size', 'distance', 'units', 'color', 'alpha', 'thickness', 'offset_x', 'offset_y'}`
    - `lighting`: `{'darkness', 'token_vision', 'fog_exploration', 'global_light', 'reset_fog'}`
    - `options`: `{'new_name', 'folder_name', 'clear_folder', 'width', 'height', 'clear_background', 'auto_fit_image', 'playlist_name', 'play_playlist', 'stop_all_playlists', 'journal_name', 'activate', 'view'}`
    """
    opts = options or {}
    lt = lighting or {}
    g = dict(grid or {})
    if "offset_x" in g and "offsetX" not in g:
        g["offsetX"] = g.pop("offset_x")
    if "offset_y" in g and "offsetY" not in g:
        g["offsetY"] = g.pop("offset_y")

    b64, bg_path, auto_fname, err = await _resolve_map_image(
        background_url, opts.get("new_name") or scene_name_or_id or "scene"
    )
    if err:
        return to_tool_result({"error": err})

    return to_tool_result(
        await execute_in_foundry(
            "update_scene",
            {
                "query": scene_name_or_id,
                "new_name": opts.get("new_name", ""),
                "folder": opts.get("folder_name", opts.get("folder", "")),
                "clear_folder": opts.get("clear_folder", False),
                "navigation": opts.get("navigation"),
                "nav_name": opts.get("nav_name"),
                "width": opts.get("width"),
                "height": opts.get("height"),
                "padding": opts.get("padding"),
                "background_base64": b64,
                "background_path": bg_path,
                "background_filename": opts.get("background_filename", "") or auto_fname,
                "clear_background": opts.get("clear_background", False),
                "auto_fit_image": opts.get("auto_fit_image", False),
                "background_color": opts.get("background_color", ""),
                "background_offset_x": opts.get("background_offset_x"),
                "background_offset_y": opts.get("background_offset_y"),
                "grid": g,
                "token_vision": lt.get("token_vision"),
                "fog_exploration": lt.get("fog_exploration"),
                "reset_fog": lt.get("reset_fog", False),
                "global_light": lt.get("global_light"),
                "darkness": lt.get("darkness"),
                "playlist_name": opts.get("playlist_name", ""),
                "play_playlist": opts.get("play_playlist", ""),
                "stop_all_playlists": opts.get("stop_all_playlists", False),
                "journal_name": opts.get("journal_name", ""),
                "activate": opts.get("activate", False),
                "view": opts.get("view", False),
                "updates": updates or {},
            },
            timeout=35.0,
        )
    )


@mcp.tool(annotations=DESTRUCTIVE)
async def update_scene_elements(
    scene_name_or_id: str = "",
    add: dict[str, list[dict[str, Any]]] | None = None,
    update: dict[str, list[dict[str, Any]]] | None = None,
    remove: dict[str, list[str]] | None = None,
    clear: list[Literal["walls", "lights", "notes", "drawings", "tiles"]] | None = None,
    delete_all_token_matches: bool = False,
) -> CallToolResult:
    """Batch-add, update, remove, or clear canvas elements on a scene (viewed scene if empty).
    - `add`: Keys `'walls'`, `'lights'`, `'notes'`, `'drawings'`, `'tiles'`.
    - `update`: Keys `'walls'`, `'lights'`, `'notes'`, `'tokens'` (include `'id'` or `'query'`).
    - `remove`: Keys `'walls'`, `'lights'`, `'notes'`, `'drawings'`, `'tiles'`, `'tokens'` (IDs or names).
    """
    to_add = add or {}
    to_upd = update or {}
    to_rem = remove or {}
    clear_set = set(clear or [])

    return to_tool_result(
        await execute_in_foundry(
            "update_scene_elements",
            {
                "query": scene_name_or_id,
                "walls_to_add": to_add.get("walls", []),
                "walls_to_update": to_upd.get("walls", []),
                "walls_to_remove": to_rem.get("walls", []),
                "clear_all_walls": "walls" in clear_set,
                "lights_to_add": to_add.get("lights", []),
                "lights_to_update": to_upd.get("lights", []),
                "lights_to_remove": to_rem.get("lights", []),
                "clear_all_lights": "lights" in clear_set,
                "notes_to_add": to_add.get("notes", []),
                "notes_to_update": to_upd.get("notes", []),
                "notes_to_remove": to_rem.get("notes", []),
                "clear_all_notes": "notes" in clear_set,
                "drawings_to_add": to_add.get("drawings", []),
                "drawings_to_remove": to_rem.get("drawings", []),
                "clear_all_drawings": "drawings" in clear_set,
                "tiles_to_add": to_add.get("tiles", []),
                "tiles_to_remove": to_rem.get("tiles", []),
                "clear_all_tiles": "tiles" in clear_set,
                "tokens_to_update": to_upd.get("tokens", []),
                "tokens_to_remove": to_rem.get("tokens", []),
                "delete_all_token_matches": delete_all_token_matches,
            },
            timeout=35.0,
        )
    )


@mcp.tool(annotations=DESTRUCTIVE_IDEMPOTENT)
async def delete_scene(
    scene_name_or_id: str,
    allow_active: bool = False,
) -> CallToolResult:
    """Delete a scene by name or ID (refuses to delete the active scene unless `allow_active=True`)."""
    return to_tool_result(
        await execute_in_foundry(
            "delete_scene",
            {"query": scene_name_or_id, "allow_active": allow_active},
            timeout=25.0,
        )
    )


SNAPSHOT_TTL_SECONDS = 900
SNAPSHOT_MAX_ITEMS = 25
SNAPSHOT_URL_PREFIX = "/" + (os.getenv("SNAPSHOT_URL_PREFIX", "/mcp/snapshots").strip().strip("/") or "mcp/snapshots")
SNAPSHOT_CACHE: dict[str, dict[str, Any]] = {}


def _prune_expired_snapshots(now: float | None = None) -> float:
    ts = time.time() if now is None else now
    expired = [k for k, v in SNAPSHOT_CACHE.items() if v["expires_at"] <= ts]
    for k in expired:
        SNAPSHOT_CACHE.pop(k, None)
    return ts


def _store_snapshot(raw_bytes: bytes, mime_type: str, meta: dict[str, Any] | None = None) -> str:
    """Cache snapshot bytes in memory with a 15-minute TTL and return its public URL."""
    now = _prune_expired_snapshots()

    while len(SNAPSHOT_CACHE) >= SNAPSHOT_MAX_ITEMS:
        oldest_key = min(SNAPSHOT_CACHE, key=lambda k: SNAPSHOT_CACHE[k]["created_at"])
        SNAPSHOT_CACHE.pop(oldest_key, None)

    ext = "png" if "png" in mime_type else "webp" if "webp" in mime_type else "jpg"
    filename = f"{secrets.token_urlsafe(24)}.{ext}"
    m = meta or {}
    SNAPSHOT_CACHE[filename] = {
        "bytes": raw_bytes,
        "mime_type": mime_type,
        "created_at": now,
        "expires_at": now + SNAPSHOT_TTL_SECONDS,
        "scene_name": str(m.get("sceneName") or "Scene"),
        "mode": str(m.get("mode") or "scene"),
        "width": m.get("imageWidth"),
        "height": m.get("imageHeight"),
        "grid_size": m.get("gridSize"),
    }
    return f"{PUBLIC_BASE_URL}{SNAPSHOT_URL_PREFIX}/{filename}"


@mcp.tool(annotations=PATCH)
async def capture_scene_snapshot(
    scene_name_or_id: str = "",
    mode: Literal["scene", "viewport", "region"] = "scene",
    focus_token: str = "",
    region: dict[str, Any] | None = None,
    options: dict[str, Any] | None = None,
) -> CallToolResult:
    """Capture a visual snapshot of a scene (viewed if empty) with chessboard grid labels (`A1`, `H10`, ...) as MCP `ImageContent` plus a `markdownImage` URL.
    - `region`: `{'cell': 'H10', 'radius_cells': 5}`, `{'cell_range': 'G8:M13'}`, or `{'x', 'y', 'width', 'height'}` (or set `focus_token`).
    - `options`: `{'max_dimension': 1024, 'image_format': 'jpeg'|'webp'|'png', 'show_coordinates': True, 'show_token_labels': True, 'show_regions': True, 'include_padding': False, 'switch_view': True}`.
    """
    opts = options or {}
    reg = region or {}
    payload: dict[str, Any] = {
        "query": scene_name_or_id,
        "mode": mode,
        "focus_token": focus_token,
        "max_dimension": opts.get("max_dimension", 1024),
        "format": opts.get("image_format", opts.get("format", "jpeg")),
        "show_coordinates": opts.get("show_coordinates", True),
        "show_token_labels": opts.get("show_token_labels", True),
        "show_regions": opts.get("show_regions", True),
        "include_padding": opts.get("include_padding", False),
        "switch_view": opts.get("switch_view", True),
    }
    for key in ("x", "y", "width", "height", "cell", "cell_range", "radius_cells"):
        if reg.get(key) is not None:
            payload[key] = reg[key]

    res = await execute_in_foundry("capture_scene_snapshot", payload, timeout=35.0)
    if not isinstance(res, dict) or res.get("error"):
        err_msg = res.get("error") if isinstance(res, dict) else "Unexpected bridge response"
        return CallToolResult(
            content=[TextContent(type="text", text=json.dumps({"error": err_msg}, separators=(",", ":")))],
            isError=True,
        )

    image_b64 = str(res.pop("imageBase64", "") or "")
    mime_type = str(res.get("mimeType") or "image/jpeg")
    if not image_b64:
        return CallToolResult(
            content=[
                TextContent(
                    type="text",
                    text=json.dumps({"error": "Foundry returned an empty snapshot image."}, separators=(",", ":")),
                )
            ],
            isError=True,
        )

    try:
        raw_bytes = base64.b64decode(image_b64)
        snapshot_url = _store_snapshot(raw_bytes, mime_type, meta=res)
        scene_label = res.get("sceneName") or "Scene"
        res["snapshotUrl"] = snapshot_url
        res["markdownImage"] = f"![{scene_label} Snapshot]({snapshot_url})"
        res["expiresInSeconds"] = SNAPSHOT_TTL_SECONDS
    except Exception:
        pass

    return CallToolResult(
        content=[
            TextContent(type="text", text=json.dumps(prune_payload(res), separators=(",", ":"))),
            ImageContent(type="image", data=image_b64, mimeType=mime_type),
        ]
    )


def _clean_schema_for_gemini(node: Any) -> Any:
    """Recursively strip Pydantic `title` and unwrap nullable `anyOf` while preserving `additionalProperties` for Gemini compatibility."""
    if isinstance(node, list):
        return [_clean_schema_for_gemini(item) for item in node]
    if not isinstance(node, dict):
        return node

    out: dict[str, Any] = {}
    for k, v in node.items():
        if k == "title":
            continue
        out[k] = _clean_schema_for_gemini(v)

    any_of = out.get("anyOf")
    if isinstance(any_of, list):
        non_null = [b for b in any_of if not (isinstance(b, dict) and b.get("type") == "null")]
        if len(non_null) == 1 and isinstance(non_null[0], dict):
            out.pop("anyOf", None)
            if out.get("default") is None:
                out.pop("default", None)
            merged = dict(non_null[0])
            merged.update(out)
            out = merged

    return out


def optimize_schemas_for_gemini(server_inst: MCPServer) -> None:
    """Normalize registered tool input schemas in-place for Gemini function calling and minimal tools/list token overhead."""
    tool_mgr = getattr(server_inst, "_tool_manager", None)
    if tool_mgr is None or not hasattr(tool_mgr, "list_tools"):
        return
    for tool in tool_mgr.list_tools():
        if isinstance(getattr(tool, "parameters", None), dict):
            tool.parameters = _clean_schema_for_gemini(tool.parameters)


optimize_schemas_for_gemini(mcp)


@mcp.custom_route("/mcp/snapshots", methods=["GET"])
@mcp.custom_route("/mcp/snapshots/", methods=["GET"])
@mcp.custom_route("/mcp/snapshots/index.html", methods=["GET"])
@mcp.custom_route("/snapshots", methods=["GET"])
@mcp.custom_route("/snapshots/", methods=["GET"])
@mcp.custom_route("/snapshots/index.html", methods=["GET"])
async def serve_snapshot_index(request: Request) -> Response:
    now = _prune_expired_snapshots()
    items = sorted(SNAPSHOT_CACHE.items(), key=lambda kv: kv[1]["created_at"], reverse=True)
    prefix = SNAPSHOT_URL_PREFIX

    cards_html: list[str] = []
    for fname, entry in items:
        scene_name = html.escape(str(entry.get("scene_name") or "Scene"))
        mode = html.escape(str(entry.get("mode") or "scene"))
        w = entry.get("width")
        h = entry.get("height")
        dims = f"{w}&times;{h}" if w and h else ""
        size_kb = max(1, round(len(entry["bytes"]) / 1024))
        rem_sec = max(0, int(entry["expires_at"] - now))
        rem_label = f"{rem_sec // 60}m {rem_sec % 60:02d}s"
        rel_url = f"{prefix}/{fname}"
        abs_url = f"{PUBLIC_BASE_URL}{rel_url}"
        md_val = html.escape(f"![{entry.get('scene_name') or 'Scene'} Snapshot]({abs_url})", quote=True)
        abs_attr = html.escape(abs_url, quote=True)
        rel_attr = html.escape(rel_url, quote=True)
        meta_bits = " &middot; ".join(b for b in [mode, dims, f"{size_kb} KB", f"expires in {rem_label}"] if b)
        cards_html.append(
            f'<article class="card">'
            f'<a class="thumb" href="{rel_attr}" data-full="{rel_attr}" data-title="{scene_name}">'
            f'<img src="{rel_attr}" alt="{scene_name}" loading="lazy"></a>'
            f'<div class="info"><div class="title">{scene_name}</div>'
            f'<div class="meta">{meta_bits}</div>'
            f'<div class="actions">'
            f'<a class="btn" href="{rel_attr}" target="_blank" rel="noopener">Open</a>'
            f'<button class="btn" type="button" data-copy="{abs_attr}">Copy URL</button>'
            f'<button class="btn" type="button" data-copy="{md_val}">Copy Markdown</button>'
            f'</div></div></article>'
        )

    body_content = (
        f'<div class="grid">{"".join(cards_html)}</div>'
        if cards_html
        else '<div class="empty">No active scene snapshots in cache.<br>'
        'Call <code>capture_scene_snapshot</code> from your AI client to capture a Foundry VTT scene.</div>'
    )

    page = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Foundry VTT Scene Snapshots</title>
<style>
  :root {{ color-scheme: dark; --bg:#0f172a; --card:#1e293b; --border:#334155; --text:#f8fafc; --muted:#94a3b8; --accent:#38bdf8; }}
  * {{ box-sizing:border-box; }}
  body {{ margin:0; font-family:system-ui,-apple-system,sans-serif; background:var(--bg); color:var(--text); }}
  header {{ display:flex; align-items:center; justify-content:space-between; gap:12px; padding:16px 24px; border-bottom:1px solid var(--border); background:#0b1220; position:sticky; top:0; z-index:10; }}
  h1 {{ margin:0; font-size:18px; font-weight:600; }}
  .sub {{ color:var(--muted); font-size:13px; }}
  main {{ max-width:1280px; margin:0 auto; padding:24px; }}
  .grid {{ display:grid; grid-template-columns:repeat(auto-fill,minmax(320px,1fr)); gap:18px; }}
  .card {{ background:var(--card); border:1px solid var(--border); border-radius:10px; overflow:hidden; display:flex; flex-direction:column; }}
  .thumb {{ display:block; background:#020617; aspect-ratio:16/10; overflow:hidden; }}
  .thumb img {{ width:100%; height:100%; object-fit:contain; display:block; }}
  .info {{ padding:12px 14px; display:flex; flex-direction:column; gap:8px; }}
  .title {{ font-weight:600; font-size:15px; }}
  .meta {{ font-size:12px; color:var(--muted); }}
  .actions {{ display:flex; flex-wrap:wrap; gap:8px; margin-top:4px; }}
  .btn {{ background:#0f172a; color:var(--text); border:1px solid var(--border); border-radius:6px; padding:5px 10px; font-size:12px; cursor:pointer; text-decoration:none; }}
  .btn:hover {{ border-color:var(--accent); color:var(--accent); }}
  .empty {{ text-align:center; color:var(--muted); padding:64px 20px; border:1px dashed var(--border); border-radius:12px; line-height:1.7; }}
  code {{ background:#1e293b; padding:2px 6px; border-radius:4px; color:#e2e8f0; }}
  #lightbox {{ position:fixed; inset:0; background:rgba(2,6,23,.92); display:none; align-items:center; justify-content:center; flex-direction:column; gap:12px; padding:24px; z-index:100; }}
  #lightbox.open {{ display:flex; }}
  #lightbox img {{ max-width:95vw; max-height:85vh; border-radius:8px; border:1px solid var(--border); }}
  #lightbox .cap {{ color:var(--muted); font-size:14px; }}
</style>
</head>
<body>
<header>
  <div>
    <h1>Foundry VTT Scene Snapshots</h1>
    <div class="sub">{len(items)} active (TTL {SNAPSHOT_TTL_SECONDS // 60}m, max {SNAPSHOT_MAX_ITEMS})</div>
  </div>
  <button class="btn" type="button" onclick="location.reload()">Refresh</button>
</header>
<main>{body_content}</main>
<div id="lightbox" onclick="this.classList.remove('open')">
  <img id="lb-img" src="" alt="">
  <div id="lb-cap" class="cap"></div>
</div>
<script>
  document.querySelectorAll('[data-copy]').forEach(btn => {{
    btn.addEventListener('click', async () => {{
      const orig = btn.textContent;
      try {{ await navigator.clipboard.writeText(btn.dataset.copy); btn.textContent = 'Copied!'; }}
      catch {{ btn.textContent = 'Copy failed'; }}
      setTimeout(() => btn.textContent = orig, 1200);
    }});
  }});
  const lb = document.getElementById('lightbox');
  const lbImg = document.getElementById('lb-img');
  const lbCap = document.getElementById('lb-cap');
  document.querySelectorAll('.thumb').forEach(a => {{
    a.addEventListener('click', e => {{
      e.preventDefault();
      lbImg.src = a.dataset.full;
      lbCap.textContent = a.dataset.title;
      lb.classList.add('open');
    }});
  }});
  document.addEventListener('keydown', e => {{ if (e.key === 'Escape') lb.classList.remove('open'); }});
</script>
</body>
</html>"""
    return HTMLResponse(
        content=page,
        headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"},
    )


@mcp.custom_route("/mcp/snapshots/{filename}", methods=["GET"])
@mcp.custom_route("/snapshots/{filename}", methods=["GET"])
async def serve_snapshot(request: Request) -> Response:
    filename = request.path_params.get("filename", "")
    if filename == "index.html":
        return await serve_snapshot_index(request)
    entry = SNAPSHOT_CACHE.get(filename)
    now = time.time()
    if not entry or entry["expires_at"] <= now:
        SNAPSHOT_CACHE.pop(filename, None)
        return JSONResponse({"error": "Snapshot not found or expired."}, status_code=404)

    return Response(
        content=entry["bytes"],
        media_type=entry["mime_type"],
        headers={
            "Cache-Control": f"private, max-age={SNAPSHOT_TTL_SECONDS}",
            "X-Content-Type-Options": "nosniff",
        },
    )


# --- OAuth 2.0 Discovery, Authorization & Token Endpoints ---
@mcp.custom_route("/.well-known/oauth-authorization-server", methods=["GET"])
@mcp.custom_route("/.well-known/oauth-authorization-server/mcp", methods=["GET"])
async def oauth_metadata(request: Request) -> Response:
    return JSONResponse({
        "issuer": PUBLIC_BASE_URL,
        "authorization_endpoint": f"{PUBLIC_BASE_URL}/authorize",
        "token_endpoint": f"{PUBLIC_BASE_URL}/token",
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "scopes_supported": ["mcp"],
        "resource_indicators_supported": True,
        "code_challenge_methods_supported": ["S256", "plain"],
        "token_endpoint_auth_methods_supported": ["client_secret_post", "client_secret_basic"],
    })


@mcp.custom_route("/.well-known/oauth-protected-resource", methods=["GET"])
@mcp.custom_route("/.well-known/oauth-protected-resource/mcp", methods=["GET"])
async def oauth_protected_resource(request: Request) -> Response:
    return JSONResponse({
        "resource": f"{PUBLIC_BASE_URL}/mcp",
        "authorization_servers": [PUBLIC_BASE_URL],
        "bearer_methods_supported": ["header"],
    })


def _redirect_uri_allowed(redirect_uri: str) -> bool:
    if not OAUTH_ALLOWED_REDIRECT_URIS:
        print(f"OAUTH: allowing unlisted redirect_uri (add to OAUTH_ALLOWED_REDIRECT_URIS): {redirect_uri}")
        return True
    for allowed in OAUTH_ALLOWED_REDIRECT_URIS:
        if allowed.endswith("*"):
            if redirect_uri.startswith(allowed[:-1]):
                return True
        elif redirect_uri == allowed:
            return True
    return False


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
    parsed_redirect = urlparse(redirect_uri)
    if parsed_redirect.scheme not in {"http", "https"} or not parsed_redirect.netloc or parsed_redirect.fragment:
        return JSONResponse({"error": "invalid_request", "error_description": "Malformed redirect_uri"}, status_code=400)
    if not _redirect_uri_allowed(redirect_uri):
        # Do not redirect to an unregistered URI (open-redirect / code-theft protection).
        return JSONResponse(
            {"error": "invalid_request", "error_description": "redirect_uri is not registered"},
            status_code=400,
        )
    if not code_challenge:
        if OAUTH_REQUIRE_PKCE:
            return JSONResponse(
                {"error": "invalid_request", "error_description": "PKCE code_challenge is required"},
                status_code=400,
            )
        print("OAUTH: /authorize called without PKCE code_challenge (set OAUTH_REQUIRE_PKCE=1 to enforce).")
    if code_challenge_method not in {"S256", "plain"}:
        return JSONResponse(
            {"error": "invalid_request", "error_description": "Unsupported code_challenge_method"},
            status_code=400,
        )

    now = time.time()
    for stale in [k for k, v in AUTH_CODES.items() if v["expires_at"] < now]:
        AUTH_CODES.pop(stale, None)

    code = secrets.token_urlsafe(32)
    AUTH_CODES[code] = {
        "client_id": client_id,
        "redirect_uri": redirect_uri,
        "code_challenge": code_challenge,
        "code_challenge_method": code_challenge_method,
        "expires_at": now + 300,
    }

    params = {"code": code}
    if state:
        params["state"] = state
    separator = "&" if "?" in redirect_uri else "?"
    return RedirectResponse(url=f"{redirect_uri}{separator}{urlencode(params)}", status_code=302)


_SENSITIVE_FORM_KEYS = {"client_secret", "code", "code_verifier", "refresh_token"}


@mcp.custom_route("/token", methods=["POST"])
async def oauth_token(request: Request) -> Response:
    form = await request.form()
    print("TOKEN REQUEST FORM:", {k: ("***" if k in _SENSITIVE_FORM_KEYS else v) for k, v in form.items()})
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
        if entry.get("client_id") != client_id:
            return JSONResponse({"error": "invalid_grant", "error_description": "Code was issued to another client"}, status_code=400)
        form_redirect = str(form.get("redirect_uri", ""))
        if form_redirect and form_redirect != entry.get("redirect_uri"):
            return JSONResponse({"error": "invalid_grant", "error_description": "redirect_uri mismatch"}, status_code=400)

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
        incoming_rt = str(form.get("refresh_token", ""))
        if not incoming_rt or incoming_rt not in REFRESH_TOKENS:
            return JSONResponse({"error": "invalid_grant", "error_description": "Invalid refresh_token"}, status_code=400)
        REFRESH_TOKENS.discard(incoming_rt)
    else:
        return JSONResponse({"error": "unsupported_grant_type"}, status_code=400)

    access_token = secrets.token_urlsafe(48)
    refresh_token = secrets.token_urlsafe(48)

    backend_ttl = 86400 * 30
    ACCESS_TOKENS[access_token] = time.time() + backend_ttl
    save_tokens(ACCESS_TOKENS)

    REFRESH_TOKENS.add(refresh_token)
    save_refresh_tokens(REFRESH_TOKENS)

    return JSONResponse(
        {
            "access_token": access_token,
            "refresh_token": refresh_token,
            "token_type": "Bearer",
            "expires_in": 3600,
            "scope": "mcp",
        },
        headers={
            "Cache-Control": "no-store",
            "Pragma": "no-cache",
        },
    )


class McpAsgiMiddleware:
    """Pure ASGI middleware for Bearer auth, Accept header normalization, and GET 405 on /mcp."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        path = scope.get("path", "")
        method = scope.get("method", "GET").upper()

        is_snapshot_path = path == "/mcp/snapshots" or path.startswith("/mcp/snapshots/")
        is_mcp_rpc = (path == "/mcp" or path.startswith("/mcp/")) and not is_snapshot_path
        if is_mcp_rpc:
            auth = ""
            filtered_headers = []
            for k, v in scope.get("headers", []):
                lk = k.lower()
                if lk == b"authorization":
                    auth = v.decode("latin-1")
                if lk != b"accept":
                    filtered_headers.append((k, v))

            if not auth.startswith("Bearer "):
                resp = JSONResponse(
                    {"error": "unauthorized"},
                    status_code=401,
                    headers={
                        "WWW-Authenticate": (
                            f'Bearer resource_metadata="{PUBLIC_BASE_URL}/.well-known/oauth-protected-resource"'
                        )
                    },
                )
                await resp(scope, receive, send)
                return

            token = auth.split(" ", 1)[1].strip()
            expiry = ACCESS_TOKENS.get(token)
            if not expiry or expiry < time.time():
                if token in ACCESS_TOKENS:
                    ACCESS_TOKENS.pop(token, None)
                    save_tokens(ACCESS_TOKENS)
                resp = JSONResponse(
                    {"error": "invalid_token"},
                    status_code=401,
                    headers={
                        "WWW-Authenticate": (
                            f'Bearer resource_metadata="{PUBLIC_BASE_URL}/.well-known/oauth-protected-resource"'
                        )
                    },
                )
                await resp(scope, receive, send)
                return

            if method == "GET":
                resp = Response(status_code=405, headers={"Allow": "POST, DELETE"})
                await resp(scope, receive, send)
                return

            filtered_headers.append((b"accept", b"application/json, text/event-stream"))
            scope = dict(scope, headers=filtered_headers)

            if method == "POST":
                req_chunks: list[bytes] = []
                while True:
                    msg = await receive()
                    if msg.get("type") == "http.request":
                        req_chunks.append(msg.get("body", b""))
                        if not msg.get("more_body", False):
                            break
                    else:
                        break
                req_body = b"".join(req_chunks)

                rpc_method = "?"
                rpc_tool = ""
                try:
                    req_obj = json.loads(req_body.decode("utf-8"))
                    if isinstance(req_obj, dict):
                        rpc_method = str(req_obj.get("method", "?"))
                        params = req_obj.get("params")
                        if isinstance(params, dict) and params.get("name"):
                            rpc_tool = f" tool={params['name']}"
                except Exception:
                    pass

                sent_req = False

                async def replay_receive():
                    nonlocal sent_req
                    if not sent_req:
                        sent_req = True
                        return {"type": "http.request", "body": req_body, "more_body": False}
                    return await receive()

                resp_status = 0
                resp_chunks: list[bytes] = []

                async def logging_send(message):
                    nonlocal resp_status
                    if message.get("type") == "http.response.start":
                        resp_status = int(message.get("status", 0))
                    elif message.get("type") == "http.response.body":
                        resp_chunks.append(message.get("body", b""))
                        if not message.get("more_body", False):
                            raw_resp = b"".join(resp_chunks)
                            detail = f"{len(raw_resp)}B"
                            try:
                                robj = json.loads(raw_resp.decode("utf-8"))
                                if isinstance(robj, dict):
                                    if "error" in robj:
                                        detail = f"RPC_ERROR={robj['error']}"
                                    elif isinstance(robj.get("result"), dict):
                                        res = robj["result"]
                                        if res.get("isError"):
                                            first = (res.get("content") or [{}])[0]
                                            detail = f"isError=True {str(first.get('text', ''))[:240]}"
                                        elif "tools" in res:
                                            detail = f"{len(res['tools'])} tools ({len(raw_resp)}B)"
                                        else:
                                            detail = f"ok ({len(raw_resp)}B)"
                            except Exception:
                                pass
                            print(
                                f"MCP RPC: {rpc_method}{rpc_tool} status={resp_status} -> {detail}",
                                flush=True,
                            )
                    await send(message)

                await self.app(scope, replay_receive, logging_send)
                return

        await self.app(scope, receive, send)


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
        if hasattr(mcp.settings, "stateless_http"):
            mcp.settings.stateless_http = True
        if hasattr(mcp.settings, "json_response"):
            mcp.settings.json_response = True
        app = mcp.streamable_http_app()
    else:
        app = mcp.streamable_http_app(
            transport_security=security,
            stateless_http=True,
            json_response=True,
        )

    app = McpAsgiMiddleware(app)
    uvicorn.run(app, host=MCP_HOST, port=MCP_PORT)