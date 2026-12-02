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
from urllib.parse import urlencode, urlparse

import aiohttp
import uvicorn
from aiohttp import web
from mcp.server.mcpserver import MCPServer
from mcp.server.transport_security import TransportSecuritySettings
from mcp.types import CallToolResult, ImageContent, TextContent
from starlette.requests import Request
from starlette.responses import JSONResponse, RedirectResponse, Response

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


async def fetch_image_as_base64(url: str) -> tuple[str, str]:
    """Download an image server-side and return (base64_str, inferred_ext)."""
    timeout = aiohttp.ClientTimeout(total=20)
    headers = {"User-Agent": "Foundry-MCP-Bridge/1.0"}
    async with aiohttp.ClientSession(timeout=timeout, headers=headers) as session:
        async with session.get(url, allow_redirects=True) as resp:
            if resp.status >= 400:
                raise RuntimeError(f"Failed to download image URL (HTTP {resp.status})")
            content_type = resp.headers.get("Content-Type", "").lower()
            raw = await resp.read()

    if "jpeg" in content_type or "jpg" in content_type:
        ext = "jpg"
    elif "webp" in content_type:
        ext = "webp"
    elif "png" in content_type:
        ext = "png"
    else:
        path_ext = Path(urlparse(url).path).suffix.lstrip(".").lower()
        ext = path_ext if path_ext in {"png", "jpg", "jpeg", "webp"} else "png"

    return base64.b64encode(raw).decode("ascii"), ext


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
mcp = MCPServer(
    "foundry-vtt",
    instructions="Control and inspect the active Foundry VTT world, actors, combat tracker, journals, and roll tables.",
    lifespan=lifespan,
)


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
async def create_actor(
    name: str,
    actor_type: str = "npc",
    system_data: dict[str, Any] | None = None,
    items: list[dict[str, Any]] | None = None,
    folder_name: str = "",
) -> dict[str, Any]:
    """Create a brand-new Monster, NPC, or Character actor in Foundry VTT with optional system stats, embedded items/attacks/features, and folder."""
    return await execute_in_foundry(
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


@mcp.tool()
async def update_actor(
    actor_name_or_id: str,
    updates: dict[str, Any],
) -> dict[str, Any]:
    """Update a Foundry VTT actor's sheet fields and stats (use update_actor_items for inventory/spells/features, and set_actor_portrait for art).
    Common D&D 5e dot-paths in updates: 'name', 'system.abilities.str.value', 'system.attributes.hp.max', 'system.attributes.hp.temp', 'system.attributes.ac.flat', 'system.attributes.movement.walk', 'system.currency.gp', 'system.details.xp.value', 'system.details.biography.value'.
    """
    return await execute_in_foundry(
        "update_actor",
        {
            "query": actor_name_or_id,
            "updates": updates,
        },
    )


@mcp.tool()
async def set_actor_portrait(
    actor_name_or_id: str,
    image_url: str,
    image_filename: str = "",
    update_token_image: bool = True,
) -> dict[str, Any]:
    """Set a Foundry VTT actor's portrait (and optionally prototype + active scene token art) from an HTTP(S) image URL or an internal Foundry asset path."""
    image_source = image_url.strip()
    if not image_source:
        return {"error": "image_url cannot be empty."}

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
            return {"error": f"Failed to fetch image_url: {exc}"}
    else:
        resolved_path = image_source

    return await execute_in_foundry(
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


@mcp.tool()
async def update_actor_items(
    actor_name_or_id: str,
    items_to_add: list[dict[str, Any]] | None = None,
    items_to_update: list[dict[str, Any]] | None = None,
    items_to_remove: list[str] | None = None,
    delete_all_matches: bool = False,
    auto_remove_empty: bool = False,
) -> dict[str, Any]:
    """Batch-manage items, weapons, spells, consumables, and features on a Foundry VTT actor in one call.
    - items_to_add: list of new item dicts (e.g. {'name': 'Longsword', 'type': 'weapon', 'system': {...}}).
    - items_to_update: list of patch dicts targeting existing items via 'query' (item ID or name), supporting 'quantity', 'quantity_delta' (e.g. -1), 'equipped' (bool), 'attuned' (bool), 'prepared' (bool), 'new_name', 'remove_if_zero' (bool), and nested 'system' dicts.
    - items_to_remove: list of item names or IDs to delete off the actor.
    - delete_all_matches: if True, removes every matching item per entry in items_to_remove instead of just one.
    - auto_remove_empty: if True, automatically deletes updated items whose quantity drops to 0 or below.
    """
    return await execute_in_foundry(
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


@mcp.tool()
async def create_item(
    name: str,
    item_type: str = "equipment",
    system_data: dict[str, Any] | None = None,
    target_actor_name_or_id: str = "",
    folder_name: str = "",
) -> dict[str, Any]:
    """Create a D&D 5e spell, weapon, magic item, consumable, or feat in the Foundry Items sidebar, or embed it directly onto a specific actor if target_actor_name_or_id is provided."""
    return await execute_in_foundry(
        "create_item",
        {
            "name": name,
            "type": item_type,
            "system": system_data or {},
            "actor_query": target_actor_name_or_id,
            "folder": folder_name,
        },
    )


@mcp.tool()
async def spawn_tokens(
    spawns: list[dict[str, Any]],
    scene_name_or_id: str = "",
) -> dict[str, Any]:
    """Spawn one or more actor tokens onto a Foundry VTT scene (defaults to the active scene if scene_name_or_id is empty). Each item in spawns takes {'actor': 'Name or ID', 'count': 1, 'x': 1000, 'y': 1000, 'hidden': False, 'name': 'Optional Custom Label'}."""
    return await execute_in_foundry(
        "spawn_tokens",
        {"spawns": spawns, "scene_query": scene_name_or_id},
    )


@mcp.tool()
async def manage_combat(
    action: str,
    combatant_queries: list[str] | None = None,
    roll_npc_initiative: bool = True,
) -> dict[str, Any]:
    """Manage a Foundry VTT combat encounter. Supported actions: 'create_encounter' (creates combat & adds matching scene tokens/actors), 'add_combatants', 'roll_npc', 'start_combat', 'next_turn', 'end_combat'."""
    return await execute_in_foundry(
        "manage_combat",
        {
            "combat_action": action,
            "queries": combatant_queries or [],
            "roll_npc": roll_npc_initiative,
        },
    )


@mcp.tool()
async def list_compendiums(
    document_type: str = "",
    package_type: str = "",
) -> dict[str, Any]:
    """List installed Foundry VTT compendium packs with metadata (packId, label, documentType, packageType, locked state, folder, ownership, and documentCount).
    Optionally filter by document_type (e.g. 'Actor', 'Item', 'JournalEntry', 'RollTable') or package_type ('world', 'system', 'module').
    """
    return await execute_in_foundry(
        "list_compendiums",
        {"doc_type": document_type, "package_type": package_type},
    )


@mcp.tool()
async def create_compendium_pack(
    label: str,
    document_type: str = "Item",
    name: str = "",
    folder_name: str = "",
    locked: bool = False,
    ownership: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Create a new world-level compendium pack in Foundry VTT.
    - label: Display title shown in the Compendium sidebar (note: Foundry sets label at creation time).
    - document_type: 'Actor', 'Item', 'JournalEntry', 'RollTable', 'Scene', 'Macro', 'Playlist', 'Cards', or 'Adventure'.
    - name: Optional machine slug (auto-generated from label if omitted, resulting in packId 'world.<slug>').
    - folder_name: Optional Compendium sidebar folder to place the pack into.
    - locked: Whether to lock the pack after creation (defaults to False so entries can be added right away).
    - ownership: Optional role permission map, e.g. {'PLAYER': 'OBSERVER', 'TRUSTED': 'OBSERVER', 'ASSISTANT': 'OWNER'} using levels NONE, LIMITED, OBSERVER, OWNER.
    """
    return await execute_in_foundry(
        "create_compendium_pack",
        {
            "label": label,
            "doc_type": document_type,
            "name": name,
            "folder": folder_name,
            "locked": locked,
            "ownership": ownership or {},
        },
        timeout=30.0,
    )


@mcp.tool()
async def update_compendium_pack(
    pack_id: str,
    locked: bool | None = None,
    folder_name: str = "",
    clear_folder: bool = False,
    ownership: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Configure an existing Foundry VTT compendium pack's settings (lock/unlock, sidebar folder, and role ownership).
    - pack_id: Pack collection ID (e.g. 'world.homebrew-items'), slug, or label.
    - locked: Set False to unlock a pack for editing/deletion, or True to lock it against accidental edits.
    - folder_name: Move the pack into a Compendium sidebar folder (creates the folder if needed).
    - clear_folder: If True, removes the pack from its current Compendium sidebar folder.
    - ownership: Role permission map (roles: PLAYER, TRUSTED, ASSISTANT, GAMEMASTER; levels: NONE, LIMITED, OBSERVER, OWNER).
    """
    payload: dict[str, Any] = {
        "pack_id": pack_id,
        "folder": folder_name,
        "clear_folder": clear_folder,
        "ownership": ownership or {},
    }
    if locked is not None:
        payload["locked"] = locked
    return await execute_in_foundry("update_compendium_pack", payload)


@mcp.tool()
async def update_compendium_entries(
    pack_id: str,
    documents_to_add: list[dict[str, Any]] | None = None,
    world_documents_to_export: list[str] | None = None,
    documents_to_update: list[dict[str, Any]] | None = None,
    documents_to_remove: list[str] | None = None,
    delete_all_matches: bool = False,
) -> dict[str, Any]:
    """Batch-create, export, update, or remove documents inside an UNLOCKED Foundry VTT compendium pack.
    Returns an error if the target pack is locked — unlock it first via update_compendium_pack(pack_id, locked=False).
    - documents_to_add: New document dicts matching the pack's documentType (e.g. Item {'name': 'Sunblade', 'type': 'weapon', 'system': {...}, 'folder': 'Swords'}, Actor {'name': 'Bandit Lord', 'type': 'npc', 'system': {...}, 'items': [...]}, JournalEntry {'name': 'Lore', 'page_title': 'Overview', 'content': '<p>...</p>'}, RollTable {'name': 'Loot', 'entries': ['10 gp', 'Gem']}).
    - world_documents_to_export: Names or IDs of existing world documents (from the matching Actors/Items/Journals/Tables sidebar) to copy into the pack.
    - documents_to_update: Patch dicts targeting pack entries via 'query' (document ID or name), supporting 'new_name', 'img', 'folder', nested 'system', dot-path 'updates', and JournalEntry 'page_title'/'content'.
    - documents_to_remove: Document names or IDs to delete from the pack.
    - delete_all_matches: If True, deletes every matching entry per name in documents_to_remove instead of just the first match.
    """
    return await execute_in_foundry(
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


@mcp.tool()
async def delete_compendium_pack(
    pack_id: str,
) -> dict[str, Any]:
    """Permanently delete a world-level Foundry VTT compendium pack and all documents inside it.
    Only world packs can be deleted, and the pack must be unlocked first via update_compendium_pack(pack_id, locked=False).
    """
    return await execute_in_foundry(
        "delete_compendium_pack",
        {"pack_id": pack_id},
        timeout=30.0,
    )


@mcp.tool()
async def search_compendium(
    query: str,
    document_type: str = "",
    pack_id: str = "",
    limit: int = 15,
) -> dict[str, Any]:
    """Search installed Foundry VTT compendiums (monsters, spells, items, features, journals, tables) by name, optional document_type ('Actor', 'Item', etc.), and optional pack_id to scope to a single pack."""
    return await execute_in_foundry(
        "search_compendium",
        {
            "query": query,
            "doc_type": document_type,
            "pack_id": pack_id,
            "limit": limit,
        },
    )


@mcp.tool()
async def import_from_compendium(
    pack_id: str,
    document_id: str,
    target_actor_name_or_id: str = "",
) -> dict[str, Any]:
    """Import an entry from a Foundry compendium pack into the world sidebar, or directly into an actor's sheet if target_actor_name_or_id is specified."""
    return await execute_in_foundry(
        "import_from_compendium",
        {
            "pack_id": pack_id,
            "document_id": document_id,
            "actor_query": target_actor_name_or_id,
        },
    )


@mcp.tool()
async def create_or_update_journal(
    journal_name: str,
    page_title: str,
    html_content: str,
    folder_name: str = "",
) -> dict[str, Any]:
    """Create a new Journal Entry (or update an existing journal/page) in Foundry VTT with formatted HTML lore, handouts, or session recaps."""
    return await execute_in_foundry(
        "create_or_update_journal",
        {
            "journal_name": journal_name,
            "page_title": page_title,
            "content": html_content,
            "folder": folder_name,
        },
    )


@mcp.tool()
async def set_scene_atmosphere(
    darkness: float | None = None,
    playlist_name: str = "",
    stop_all_playlists: bool = False,
) -> dict[str, Any]:
    """Adjust the active scene's darkness level (0.0 = bright day, 1.0 = pitch black) and/or start or stop Foundry VTT audio playlists."""
    return await execute_in_foundry(
        "set_scene_atmosphere",
        {
            "darkness": darkness,
            "playlist_name": playlist_name,
            "stop_all": stop_all_playlists,
        },
    )


@mcp.tool()
async def create_and_roll_table(
    name: str,
    entries: list[str],
    formula: str = "",
    roll_now: bool = True,
    description: str = "",
) -> dict[str, Any]:
    """Create a Rollable Table in Foundry VTT from a list of text outcomes and optionally roll it immediately into chat."""
    return await execute_in_foundry(
        "create_and_roll_table",
        {
            "name": name,
            "entries": entries,
            "formula": formula,
            "roll_now": roll_now,
            "description": description,
        },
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


@mcp.tool()
async def create_faction(
    name: str,
    ranks_json: str,
    kind: str = "faction",
    description: str = "",
    identifier: str = "",
    color: str = "#c7a600",
    progress_max: int = 50,
    cap: int = 0,
    member_ids_csv: str = "",
    folder_name: str = "",
) -> dict[str, Any]:
    """Create a D&D 5e Faction actor with Faction Standing ranks, colors, and members."""
    ranks = json.loads(ranks_json) if ranks_json else []
    member_ids = [m.strip() for m in member_ids_csv.split(",") if m.strip()] if member_ids_csv else []
    return await execute_in_foundry(
        "create_faction",
        {
            "name": name,
            "identifier": identifier,
            "kind": kind,
            "description": description,
            "color": color,
            "progressMax": progress_max,
            "cap": cap if cap > 0 else None,
            "ranks": ranks,
            "memberIds": member_ids,
            "folder_name": folder_name,
        },
    )


@mcp.tool()
async def upsert_faction_compendium(
    pack_id: str,
    name: str,
    pack_label: str = "",
    identifier: str = "",
    kind: str = "faction",
    summary: str = "",
    description: str = "",
    img: str = "systems/dnd5e/icons/svg/actors/faction.svg",
    folder_name: str = "",
    color: str = "#c7a600",
    progressMax: int = 50,
    cap: int | None = None,
    ranks: list[dict[str, Any]] | None = None,
    ranks_json: str = "",
    memberIds: list[str] | None = None,
    member_ids_csv: str = "",
) -> dict[str, Any]:
    """Create or update a D&D 5e `faction` Actor directly inside a Foundry VTT Actor compendium pack with paired `system.ranks` and `flags["faction-standing"]` metadata.
    If `pack_id` does not exist yet, creates a world-level `Actor` compendium pack using `pack_label` (and unlocks the pack if locked).
    Updates an existing faction entry in-place when one with a matching `identifier` or `name` already exists in the pack.

    Args:
        pack_id: Target compendium collection ID or slug (e.g. 'world.minervas-wake-factions').
        name: Faction display name (e.g. "The Silver Tide").
        pack_label: Display title used if creating the world Actor compendium pack (e.g. "Minerva's Wake — Factions").
        identifier: Machine slug stored at `system.identifier` (defaults to slugified `name`).
        kind: Faction subtype stored at `system.type.value` (default 'faction').
        summary: Short overview stored at `system.description.summary`.
        description: Full HTML lore/body stored at `system.description.full`.
        img: Foundry asset path for the faction icon/portrait (default 'systems/dnd5e/icons/svg/actors/faction.svg').
        folder_name: Optional folder name inside the target compendium pack (created automatically if missing).
        color: Hex color string for `flags["faction-standing"].color` (default '#c7a600').
        progressMax: Maximum standing progress bar value for `flags["faction-standing"].progressMax` (default 50).
        cap: Optional numeric standing cap for `flags["faction-standing"].cap` (None for uncapped).
        ranks: List of rank dicts shaped `{'name': str, 'minScore': int, 'renown': int, 'description': str, 'icon': str}`. Threshold resolves via `minScore ?? renown ?? 1` and preserves `0` and negative integers (e.g. -2, -5, -7).
        ranks_json: Optional JSON-encoded string alternative for `ranks` (array or object of rank definitions).
        memberIds: Optional list of world Actor IDs, names, or UUIDs resolved into `system.members` as `[{'uuid': actor.uuid}]`.
        member_ids_csv: Optional comma-separated string alternative for `memberIds`.
    """
    resolved_ranks: Any = ranks
    if resolved_ranks is None and ranks_json.strip():
        try:
            resolved_ranks = json.loads(ranks_json)
        except json.JSONDecodeError as exc:
            return {"error": f"Invalid ranks_json: {exc}"}
    elif isinstance(resolved_ranks, str):
        if resolved_ranks.strip():
            try:
                resolved_ranks = json.loads(resolved_ranks)
            except json.JSONDecodeError as exc:
                return {"error": f"Invalid ranks JSON string: {exc}"}
        else:
            resolved_ranks = []

    resolved_members: list[str] = []
    if isinstance(memberIds, list):
        for item in memberIds:
            val = str(item).strip()
            if val and val not in resolved_members:
                resolved_members.append(val)
    elif isinstance(memberIds, str) and memberIds.strip():
        for part in memberIds.split(","):
            val = part.strip()
            if val and val not in resolved_members:
                resolved_members.append(val)

    if member_ids_csv.strip():
        for part in member_ids_csv.split(","):
            val = part.strip()
            if val and val not in resolved_members:
                resolved_members.append(val)

    return await execute_in_foundry(
        "upsert_faction_compendium",
        {
            "pack_id": pack_id,
            "pack_label": pack_label,
            "name": name,
            "identifier": identifier,
            "kind": kind,
            "summary": summary,
            "description": description,
            "img": img,
            "folder_name": folder_name,
            "color": color,
            "progressMax": progressMax,
            "cap": cap,
            "ranks": resolved_ranks if resolved_ranks is not None else [],
            "memberIds": resolved_members,
        },
        timeout=35.0,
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


@mcp.tool()
async def list_scenes(
    folder_name: str = "",
    navigation_only: bool = False,
) -> dict[str, Any]:
    """List all scenes in the Foundry VTT world with dimensions, grid settings, background path, darkness, active state, and embedded element counts.
    - folder_name: Optional Scenes sidebar folder filter (case-insensitive name or substring).
    - navigation_only: If True, only returns scenes visible in the top navigation bar.
    """
    return await execute_in_foundry(
        "list_scenes",
        {
            "folder": folder_name,
            "navigation_only": navigation_only,
        },
    )


@mcp.tool()
async def get_scene_details(
    scene_name_or_id: str = "",
) -> dict[str, Any]:
    """Get full configuration and embedded canvas elements (walls, doors, lights, tokens, map notes, drawings, and tiles) for a Foundry VTT scene.
    - scene_name_or_id: Scene ID or name (defaults to the active/viewed scene when empty).
    """
    return await execute_in_foundry(
        "get_scene_details",
        {"query": scene_name_or_id},
    )


@mcp.tool()
async def create_scene(
    name: str,
    width: int = 0,
    height: int = 0,
    background_url: str = "",
    background_filename: str = "",
    background_color: str = "#000000",
    padding: float = 0.25,
    grid_type: str = "square",
    grid_size: int = 100,
    grid_distance: float = 5.0,
    grid_units: str = "ft",
    grid_color: str = "#000000",
    grid_alpha: float = 0.2,
    background_offset_x: int = 0,
    background_offset_y: int = 0,
    token_vision: bool = True,
    fog_exploration: bool = True,
    global_light: bool = False,
    darkness: float = 0.0,
    navigation: bool = True,
    activate: bool = False,
    view: bool = False,
    folder_name: str = "",
    playlist_name: str = "",
    journal_name: str = "",
    walls: list[dict[str, Any]] | None = None,
    lights: list[dict[str, Any]] | None = None,
    notes: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Create a brand-new Foundry VTT Scene with optional battlemap upload, grid settings, lighting/vision, and initial walls, lights, and map pins.
    - name: Display title of the scene.
    - width / height: Canvas size in pixels. Leave 0 to auto-detect from `background_url` (or default to 4000x3000).
    - background_url: HTTP(S) image URL (downloaded server-side and uploaded to `data/ai-maps`) or an existing Foundry asset path.
    - grid_type: 'square' (default), 'gridless', 'hex_odd_r', 'hex_even_r', 'hex_odd_q', or 'hex_even_q'.
    - grid_size: Pixels per grid square/hex (default 100, minimum 20).
    - grid_distance / grid_units: Distance per grid space (default 5.0 'ft').
    - token_vision / fog_exploration / global_light / darkness (0.0–1.0): Vision and lighting rules.
    - activate: If True, immediately activates this scene for all players; `view=True` previews it for the GM without pulling players.
    - walls: Optional list of wall dicts, e.g. {'c': [x1, y1, x2, y2], 'preset': 'wall'|'door'|'locked_door'|'secret_door'|'window'|'terrain'|'invisible'|'ethereal'}.
    - lights: Optional list of ambient light dicts, e.g. {'x': 1000, 'y': 1000, 'bright': 20, 'dim': 40, 'color': '#ff9933', 'animation_type': 'torch'}.
    - notes: Optional list of map pin dicts, e.g. {'x': 1200, 'y': 800, 'journal': 'Dungeon Key', 'page': 'Room 1', 'label': '1. Entry Hall'}.
    """
    b64, bg_path, auto_fname, err = await _resolve_map_image(background_url, name)
    if err:
        return {"error": err}

    return await execute_in_foundry(
        "create_scene",
        {
            "name": name,
            "width": width,
            "height": height,
            "background_base64": b64,
            "background_path": bg_path,
            "background_filename": background_filename or auto_fname,
            "background_color": background_color,
            "padding": padding,
            "grid_type": grid_type,
            "grid_size": grid_size,
            "grid_distance": grid_distance,
            "grid_units": grid_units,
            "grid_color": grid_color,
            "grid_alpha": grid_alpha,
            "background_offset_x": background_offset_x,
            "background_offset_y": background_offset_y,
            "token_vision": token_vision,
            "fog_exploration": fog_exploration,
            "global_light": global_light,
            "darkness": darkness,
            "navigation": navigation,
            "activate": activate,
            "view": view,
            "folder": folder_name,
            "playlist_name": playlist_name,
            "journal_name": journal_name,
            "walls": walls or [],
            "lights": lights or [],
            "notes": notes or [],
        },
        timeout=35.0,
    )


@mcp.tool()
async def update_scene(
    scene_name_or_id: str = "",
    new_name: str = "",
    folder_name: str = "",
    clear_folder: bool = False,
    navigation: bool | None = None,
    nav_name: str | None = None,
    width: int | None = None,
    height: int | None = None,
    padding: float | None = None,
    background_url: str = "",
    background_filename: str = "",
    clear_background: bool = False,
    auto_fit_image: bool = False,
    background_color: str = "",
    background_offset_x: int | None = None,
    background_offset_y: int | None = None,
    grid: dict[str, Any] | None = None,
    token_vision: bool | None = None,
    fog_exploration: bool | None = None,
    reset_fog: bool = False,
    global_light: bool | None = None,
    darkness: float | None = None,
    playlist_name: str = "",
    journal_name: str = "",
    activate: bool = False,
    view: bool = False,
    updates: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Update an existing Foundry VTT scene's dimensions, battlemap image, grid, lighting, fog, linked playlist/journal, or active status.
    - scene_name_or_id: Scene ID or name (defaults to the active scene when empty).
    - background_url: HTTP(S) image URL or internal Foundry asset path; set `clear_background=True` to remove the background image, or `auto_fit_image=True` to resize scene width/height to match the new image.
    - grid: Optional dict with keys 'type' ('square'|'gridless'|'hex_odd_r'|'hex_even_r'|'hex_odd_q'|'hex_even_q'), 'size' (px), 'distance', 'units', 'color', 'alpha', 'thickness', 'offsetX', 'offsetY'.
    - reset_fog: If True, resets explored fog of war for all players on this scene.
    - playlist_name / journal_name: Link an audio playlist or journal entry by name/ID (pass 'none' to unlink).
    - activate / view: `activate=True` pulls all players onto this scene; `view=True` opens it for the GM only.
    - updates: Optional raw Foundry dot-path dict for advanced Scene fields (e.g. {'initial.x': 1500, 'initial.y': 1200, 'weather': 'rain'}).
    """
    b64, bg_path, auto_fname, err = await _resolve_map_image(
        background_url, new_name or scene_name_or_id or "scene"
    )
    if err:
        return {"error": err}

    return await execute_in_foundry(
        "update_scene",
        {
            "query": scene_name_or_id,
            "new_name": new_name,
            "folder": folder_name,
            "clear_folder": clear_folder,
            "navigation": navigation,
            "nav_name": nav_name,
            "width": width,
            "height": height,
            "padding": padding,
            "background_base64": b64,
            "background_path": bg_path,
            "background_filename": background_filename or auto_fname,
            "clear_background": clear_background,
            "auto_fit_image": auto_fit_image,
            "background_color": background_color,
            "background_offset_x": background_offset_x,
            "background_offset_y": background_offset_y,
            "grid": grid or {},
            "token_vision": token_vision,
            "fog_exploration": fog_exploration,
            "reset_fog": reset_fog,
            "global_light": global_light,
            "darkness": darkness,
            "playlist_name": playlist_name,
            "journal_name": journal_name,
            "activate": activate,
            "view": view,
            "updates": updates or {},
        },
        timeout=35.0,
    )


@mcp.tool()
async def update_scene_elements(
    scene_name_or_id: str = "",
    walls_to_add: list[dict[str, Any]] | None = None,
    walls_to_update: list[dict[str, Any]] | None = None,
    walls_to_remove: list[str] | None = None,
    clear_all_walls: bool = False,
    lights_to_add: list[dict[str, Any]] | None = None,
    lights_to_update: list[dict[str, Any]] | None = None,
    lights_to_remove: list[str] | None = None,
    clear_all_lights: bool = False,
    notes_to_add: list[dict[str, Any]] | None = None,
    notes_to_update: list[dict[str, Any]] | None = None,
    notes_to_remove: list[str] | None = None,
    clear_all_notes: bool = False,
    drawings_to_add: list[dict[str, Any]] | None = None,
    drawings_to_remove: list[str] | None = None,
    clear_all_drawings: bool = False,
    tiles_to_add: list[dict[str, Any]] | None = None,
    tiles_to_remove: list[str] | None = None,
    clear_all_tiles: bool = False,
    tokens_to_update: list[dict[str, Any]] | None = None,
    tokens_to_remove: list[str] | None = None,
    delete_all_token_matches: bool = False,
) -> dict[str, Any]:
    """Batch-add, edit, or delete walls/doors, ambient lights, map pins/notes, drawings, tiles, and placed tokens on a Foundry VTT scene.
    - scene_name_or_id: Scene ID or name (defaults to the active scene when empty). Use `get_scene_details` first to inspect existing element IDs and coordinates.
    - walls_to_add / walls_to_update: Wall dicts with 'c': [x1, y1, x2, y2] (or x1/y1/x2/y2), optional 'preset' ('wall', 'door', 'open_door', 'locked_door', 'secret_door', 'window', 'terrain', 'invisible', 'ethereal', 'one_way_left', 'one_way_right'), or individual 'door' ('none'|'door'|'secret'), 'door_state' ('closed'|'open'|'locked'), 'move' ('normal'|'none'), 'sight'/'light'/'sound' ('normal'|'limited'|'none'|'proximity'|'distance'), and 'dir' ('both'|'left'|'right'). Include 'id' in walls_to_update.
    - lights_to_add / lights_to_update: Light dicts with 'x', 'y', 'bright', 'dim', 'color' ('#ff9933'), 'alpha' (0–1), 'angle' (0–360), 'rotation', 'walls' (bool), 'vision' (bool), 'hidden' (bool), 'negative' (bool), 'animation_type' ('torch', 'pulse', 'fog', 'sunburst', 'ghost', 'fairy', etc.), 'animation_speed' (1–10), 'animation_intensity' (1–10). Include 'id' in lights_to_update.
    - notes_to_add / notes_to_update: Map pin dicts with 'x', 'y', 'journal' (journal name or ID), 'page' (optional page title or ID), 'label'/'text', 'icon' (e.g. 'icons/svg/book.svg'), 'icon_size' (>=32), 'text_color', 'global' (bool). Include 'id' or 'query' in notes_to_update.
    - drawings_to_add: Room label or zone dicts with 'x', 'y', 'width', 'height', 'shape_type' ('rectangle'|'ellipse'|'polygon'), 'points', 'text', 'font_size', 'text_color', 'stroke_color', 'fill_color', 'fill_alpha', 'hidden'.
    - tiles_to_add: Prop/roof tile dicts with 'src' (Foundry asset path), 'x', 'y', 'width', 'height', 'elevation', 'overhead' (bool), 'rotation', 'alpha', 'hidden'.
    - tokens_to_update / tokens_to_remove: Reposition, rotate, resize, hide/reveal, or delete placed tokens via 'query' or 'id' ({'query': 'Goblin 1', 'x': 1400, 'y': 900, 'hidden': False, 'elevation': 10, 'disposition': -1}).
    """
    return await execute_in_foundry(
        "update_scene_elements",
        {
            "query": scene_name_or_id,
            "walls_to_add": walls_to_add or [],
            "walls_to_update": walls_to_update or [],
            "walls_to_remove": walls_to_remove or [],
            "clear_all_walls": clear_all_walls,
            "lights_to_add": lights_to_add or [],
            "lights_to_update": lights_to_update or [],
            "lights_to_remove": lights_to_remove or [],
            "clear_all_lights": clear_all_lights,
            "notes_to_add": notes_to_add or [],
            "notes_to_update": notes_to_update or [],
            "notes_to_remove": notes_to_remove or [],
            "clear_all_notes": clear_all_notes,
            "drawings_to_add": drawings_to_add or [],
            "drawings_to_remove": drawings_to_remove or [],
            "clear_all_drawings": clear_all_drawings,
            "tiles_to_add": tiles_to_add or [],
            "tiles_to_remove": tiles_to_remove or [],
            "clear_all_tiles": clear_all_tiles,
            "tokens_to_update": tokens_to_update or [],
            "tokens_to_remove": tokens_to_remove or [],
            "delete_all_token_matches": delete_all_token_matches,
        },
        timeout=35.0,
    )


@mcp.tool()
async def delete_scene(
    scene_name_or_id: str,
    allow_active: bool = False,
) -> dict[str, Any]:
    """Permanently delete a Foundry VTT scene by name or ID.
    Refuses to delete the currently active scene unless `allow_active=True` is explicitly passed or another scene is activated first.
    """
    return await execute_in_foundry(
        "delete_scene",
        {
            "query": scene_name_or_id,
            "allow_active": allow_active,
        },
        timeout=25.0,
    )


SNAPSHOT_TTL_SECONDS = 900
SNAPSHOT_MAX_ITEMS = 25
SNAPSHOT_CACHE: dict[str, dict[str, Any]] = {}


def _store_snapshot(raw_bytes: bytes, mime_type: str) -> str:
    """Cache snapshot bytes in memory with a 15-minute TTL and return its public URL."""
    now = time.time()
    expired = [k for k, v in SNAPSHOT_CACHE.items() if v["expires_at"] <= now]
    for k in expired:
        SNAPSHOT_CACHE.pop(k, None)

    while len(SNAPSHOT_CACHE) >= SNAPSHOT_MAX_ITEMS:
        oldest_key = min(SNAPSHOT_CACHE, key=lambda k: SNAPSHOT_CACHE[k]["created_at"])
        SNAPSHOT_CACHE.pop(oldest_key, None)

    ext = "png" if "png" in mime_type else "webp" if "webp" in mime_type else "jpg"
    filename = f"{secrets.token_urlsafe(24)}.{ext}"
    SNAPSHOT_CACHE[filename] = {
        "bytes": raw_bytes,
        "mime_type": mime_type,
        "created_at": now,
        "expires_at": now + SNAPSHOT_TTL_SECONDS,
    }
    return f"{PUBLIC_BASE_URL}/snapshots/{filename}"


@mcp.tool()
async def capture_scene_snapshot(
    scene_name_or_id: str = "",
    mode: str = "scene",
    focus_token: str = "",
    x: int | None = None,
    y: int | None = None,
    width: int | None = None,
    height: int | None = None,
    max_dimension: int = 1280,
    image_format: str = "jpeg",
    show_coordinates: bool = True,
    show_token_labels: bool = True,
    include_padding: bool = False,
    switch_view: bool = True,
) -> CallToolResult:
    """Capture a live visual snapshot of a Foundry VTT scene (map, walls/lighting, drawings, tiles, and tokens) and return both native MCP ImageContent and a shareable Markdown preview URL.
    - scene_name_or_id: Scene ID or name (defaults to the active/viewed scene when empty).
    - mode: 'scene' (full map area, default), 'viewport' (current GM camera zoom/pan), or 'region' (cropped box).
    - focus_token: Optional token name or ID to center a zoomed tactical crop around.
    - x / y / width / height: Optional explicit Foundry world-pixel rectangle for 'region' mode.
    - max_dimension: Maximum output image width/height in pixels (256–2048, default 1280).
    - image_format: 'jpeg' (default, compact & universally supported), 'webp', or 'png'.
    - show_coordinates: Draws Foundry (x, y) pixel ruler ticks along the top/left edges for accurate placement of walls, lights, and tokens.
    - show_token_labels: Draws readable disposition-colored nameplates under visible tokens.
    - include_padding: In 'scene' mode, include Foundry's outer canvas padding border if True.
    - switch_view: If True and `scene_name_or_id` isn't currently viewed by the GM, switches the GM view to render it live.
    Tip: Include the returned `markdownImage` (`![...](snapshotUrl)`) in your reply whenever the user wants to see the scene in chat.
    """
    payload: dict[str, Any] = {
        "query": scene_name_or_id,
        "mode": mode,
        "focus_token": focus_token,
        "max_dimension": max_dimension,
        "format": image_format,
        "show_coordinates": show_coordinates,
        "show_token_labels": show_token_labels,
        "include_padding": include_padding,
        "switch_view": switch_view,
    }
    if x is not None:
        payload["x"] = x
    if y is not None:
        payload["y"] = y
    if width is not None:
        payload["width"] = width
    if height is not None:
        payload["height"] = height

    res = await execute_in_foundry("capture_scene_snapshot", payload, timeout=35.0)
    if not isinstance(res, dict) or res.get("error"):
        err_msg = res.get("error") if isinstance(res, dict) else "Unexpected bridge response"
        return CallToolResult(
            content=[TextContent(type="text", text=json.dumps({"error": err_msg}))],
            isError=True,
        )

    image_b64 = str(res.pop("imageBase64", "") or "")
    mime_type = str(res.get("mimeType") or "image/jpeg")
    if not image_b64:
        return CallToolResult(
            content=[
                TextContent(
                    type="text",
                    text=json.dumps({"error": "Foundry returned an empty snapshot image."}),
                )
            ],
            isError=True,
        )

    try:
        raw_bytes = base64.b64decode(image_b64)
        snapshot_url = _store_snapshot(raw_bytes, mime_type)
        scene_label = res.get("sceneName") or "Scene"
        res["snapshotUrl"] = snapshot_url
        res["markdownImage"] = f"![{scene_label} Snapshot]({snapshot_url})"
        res["expiresInSeconds"] = SNAPSHOT_TTL_SECONDS
    except Exception:
        pass

    return CallToolResult(
        content=[
            TextContent(type="text", text=json.dumps(res)),
            ImageContent(type="image", data=image_b64, mimeType=mime_type),
        ]
    )


@mcp.custom_route("/snapshots/{filename}", methods=["GET"])
async def serve_snapshot(request: Request) -> Response:
    filename = request.path_params.get("filename", "")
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
    print("TOKEN REQUEST FORM:", {k: ("***" if "secret" in k else v) for k, v in form.items()})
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
        incoming_rt = str(form.get("refresh_token", ""))
        if not incoming_rt or incoming_rt not in REFRESH_TOKENS:
            return JSONResponse({"error": "invalid_grant", "error_description": "Invalid refresh_token"}, status_code=400)
        REFRESH_TOKENS.discard(incoming_rt)
    else:
        return JSONResponse({"error": "unsupported_grant_type"}, status_code=400)

    access_token = secrets.token_urlsafe(48)
    refresh_token = secrets.token_urlsafe(48)
    expires_in = 86400 * 30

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

        if path.startswith("/mcp"):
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