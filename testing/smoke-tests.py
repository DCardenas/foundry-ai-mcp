#!/usr/bin/env python3
"""Deterministic smoke test runner for the Foundry VTT MCP server."""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import secrets
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any


def load_env_file(path: Path) -> None:
    if not path.exists():
        return
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        if line.startswith("export "):
            line = line[7:].strip()
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip().strip('"').strip("'")
        if key:
            os.environ.setdefault(key, val)


def fetch_token_pkce(
    authorize_url: str,
    token_url: str,
    client_id: str,
    client_secret: str,
    redirect_uri: str,
    timeout: float = 15.0,
) -> str:
    verifier = secrets.token_urlsafe(48)
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    challenge = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
    state = secrets.token_urlsafe(16)

    query = urllib.parse.urlencode({
        "response_type": "code",
        "client_id": client_id,
        "redirect_uri": redirect_uri,
        "state": state,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
        "scope": "mcp",
    })

    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            return None

    opener = urllib.request.build_opener(NoRedirect)
    location = ""
    try:
        opener.open(f"{authorize_url}?{query}", timeout=timeout)
    except urllib.error.HTTPError as exc:
        if exc.code in (301, 302, 303, 307, 308):
            location = exc.headers.get("Location", "")
        else:
            raise RuntimeError(f"Authorize endpoint failed with HTTP {exc.code}: {exc.read().decode('utf-8', 'replace')}") from exc

    parsed = urllib.parse.urlparse(location)
    code = urllib.parse.parse_qs(parsed.query).get("code", [""])[0]
    if not code:
        raise RuntimeError(f"No authorization code returned in redirect Location: {location!r}")

    form_body = urllib.parse.urlencode({
        "grant_type": "authorization_code",
        "code": code,
        "redirect_uri": redirect_uri,
        "code_verifier": verifier,
        "client_id": client_id,
        "client_secret": client_secret,
    }).encode("utf-8")

    req = urllib.request.Request(
        token_url,
        data=form_body,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            token_data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f"Token exchange failed with HTTP {exc.code}: {exc.read().decode('utf-8', 'replace')}") from exc

    access_token = token_data.get("access_token")
    if not access_token:
        raise RuntimeError(f"Token response missing access_token: {token_data}")
    return access_token


def post_jsonrpc(
    mcp_url: str,
    payload: dict[str, Any],
    bearer_token: str | None = None,
    host_header: str | None = None,
    timeout: float = 30.0,
) -> tuple[int, dict[str, Any]]:
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream",
    }
    if host_header:
        headers["Host"] = host_header
    if bearer_token:
        headers["Authorization"] = f"Bearer {bearer_token}"

    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(mcp_url, data=body, headers=headers, method="POST")

    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw_text = resp.read().decode("utf-8")
            status = resp.status
    except urllib.error.HTTPError as exc:
        raw_text = exc.read().decode("utf-8", "replace")
        status = exc.code

    try:
        parsed = json.loads(raw_text) if raw_text.strip() else {}
    except json.JSONDecodeError:
        parsed = {"_raw_body": raw_text}

    return status, parsed


def unwrap_tool_payload(rpc_response: dict[str, Any]) -> Any:
    if "error" in rpc_response:
        return {"error": rpc_response["error"]}
    result = rpc_response.get("result", {})
    if isinstance(result, dict) and "structuredContent" in result and result["structuredContent"] is not None:
        return result["structuredContent"]
    content = result.get("content") if isinstance(result, dict) else None
    if isinstance(content, list) and content:
        first_text = content[0].get("text") if isinstance(content[0], dict) else None
        if isinstance(first_text, str):
            try:
                return json.loads(first_text)
            except json.JSONDecodeError:
                return first_text
    return result


def main() -> int:
    default_env = Path(__file__).resolve().parent / ".env.test"
    parser = argparse.ArgumentParser(description="Smoke test Foundry VTT MCP tools locally.")
    parser.add_argument("--env-file", default=str(default_env), help="Path to local test env file (default: testing/.env.test)")
    parser.add_argument("--include-mutations", action="store_true", help="Also run state-changing/mutating tools")
    parser.add_argument("--timeout", type=float, default=30.0, help="HTTP timeout per request in seconds")
    args = parser.parse_args()

    load_env_file(Path(args.env_file))

    mcp_url = os.environ.get("MCP_SERVER_URL", "http://192.168.1.135:8000/mcp")
    host_header = os.environ.get("MCP_HOST_HEADER") or urllib.parse.urlparse(mcp_url).netloc
    auth_disabled = os.environ.get("MCP_AUTH_DISABLED", "0").strip().lower() in {"1", "true", "yes"}

    bearer_token: str | None = None
    if not auth_disabled:
        authorize_url = os.environ["OAUTH_AUTHORIZE_URL"]
        token_url = os.environ["OAUTH_TOKEN_URL"]
        client_id = os.environ["FOUNDRY_OAUTH_CLIENT_ID"]
        client_secret = os.environ["FOUNDRY_OAUTH_CLIENT_SECRET"]
        redirect_uri = os.environ.get("OAUTH_REDIRECT_URI", "http://127.0.0.1:8765/callback")

        bearer_token = fetch_token_pkce(
            authorize_url=authorize_url,
            token_url=token_url,
            client_id=client_id,
            client_secret=client_secret,
            redirect_uri=redirect_uri,
            timeout=args.timeout,
        )
        print("[AUTH] Acquired bearer token via PKCE handshake.")
    else:
        print("[AUTH] Skipped (MCP_AUTH_DISABLED=1).")

    req_id = 1
    failures = 0

    def step_call(label: str, method: str, params: dict[str, Any], verbose: bool = False) -> dict[str, Any]:
      nonlocal req_id, failures
      current_id = req_id
      req_id += 1
      status, data = post_jsonrpc(
          mcp_url=mcp_url,
          payload={"jsonrpc": "2.0", "id": current_id, "method": method, "params": params},
          bearer_token=bearer_token,
          host_header=host_header,
          timeout=args.timeout,
      )
      ok = status == 200 and isinstance(data, dict) and "error" not in data
      if method == "tools/call":
          if isinstance(data.get("result"), dict) and data["result"].get("isError"):
              ok = False
          unwrapped = unwrap_tool_payload(data)
          if isinstance(unwrapped, dict) and unwrapped.get("error"):
              ok = False
      else:
          unwrapped = data

      if ok:
          if verbose:
              print(f"[PASS] {label} (HTTP {status}): {json.dumps(unwrapped)[:300]}")
          else:
              print(f"[PASS] {label} (HTTP {status})")
      else:
          failures += 1
          print(f"[FAIL] {label} (HTTP {status})")
          print(f"       {json.dumps(unwrapped, indent=2)}")

      return unwrapped if isinstance(unwrapped, dict) else {"value": unwrapped}

    step_call(
        "initialize",
        "initialize",
        {
            "protocolVersion": "2024-11-05",
            "capabilities": {},
            "clientInfo": {"name": "foundry-mcp-smoke-test", "version": "1.0.0"},
        },
    )

    tools_list = step_call("tools/list", "tools/list", {})
    raw_tools = (
        tools_list.get("result", {}).get("tools", [])
        if isinstance(tools_list.get("result"), dict)
        else tools_list.get("tools", [])
    )
    registered_names = [
        t.get("name") for t in raw_tools if isinstance(t, dict) and t.get("name")
    ]
    print(f"[INFO] Registered tools ({len(registered_names)}): {', '.join(registered_names)}")
    unannotated = [
        t.get("name") for t in raw_tools if isinstance(t, dict) and not t.get("annotations")
    ]
    if unannotated:
        failures += 1
        print(f"[FAIL] Tools missing annotations: {', '.join(unannotated)}")

    step_call("resources/list", "resources/list", {})
    step_call("resources/read", "resources/read", {"uri": "foundry://reference/scene-elements"})
    step_call("prompts/list", "prompts/list", {})

    # Read-only / inspection tools (safe to run repeatedly)
    read_calls: list[tuple[str, dict[str, Any]]] = [
        ("get_reference", {"topic": "scene_elements"}),
        ("list_scenes", {"folder_name": "", "navigation_only": False}),
        ("get_scene", {"scene_name_or_id": ""}),
        ("get_scene", {"scene_name_or_id": "", "include": ["walls", "lights"]}),
        ("analyze_scene_layout", {"scene_name_or_id": "", "include_ascii_map": True}),
        ("search_fa_tokens", {"query": "goblin", "limit": 5}),
        ("capture_scene_snapshot", {"scene_name_or_id": "", "options": {"max_dimension": 640, "switch_view": False}}),
        ("get_combat_tracker", {}),
        ("list_actors", {"actor_type": "", "limit": 20}),
        ("get_actor_details", {"actor_name_or_id": "Vinny"}),
        ("list_compendiums", {"document_type": "", "package_type": ""}),
        ("search_compendium", {"query": "Goblin", "document_type": "Actor", "limit": 5}),
        ("list_journals", {"include_pages": False}),
        ("read_journal", {"journal_name_or_id": "", "max_chars": 2000}),
    ]

    for tool_name, tool_args in read_calls:
        step_call(f"tool:{tool_name}", "tools/call", {"name": tool_name, "arguments": tool_args})

    # Optional state-changing tools (only when --include-mutations is passed)
    if args.include_mutations:
        mutation_calls: list[tuple[str, dict[str, Any]]] = [
            ("roll_dice", {"formula": "1d20+5", "flavor": "Smoke test check", "whisper_gm": True}),
            ("send_chat_message", {"content": "<p>MCP smoke test ping</p>", "speaker": "System", "whisper_gm": True}),
            ("create_item", {"name": "Smoke Test Dagger", "item_type": "weapon", "system_data": {}, "target_actor_name_or_id": "", "folder_name": ""}),
            ("create_actor", {"name": "Smoke Test Scout", "actor_type": "npc", "system_data": {}, "items": [], "folder_name": ""}),
            ("update_actor", {"actor_name_or_id": "Smoke Test Scout", "updates": {"system.attributes.hp.value": 10}}),
            ("update_actor_items", {"actor_name_or_id": "Smoke Test Scout", "items_to_add": [{"name": "Shortbow", "type": "weapon", "system": {"damage": "1d6"}}]}),
            ("set_actor_portrait", {"actor_name_or_id": "Smoke Test Scout", "image_url": "icons/svg/mystery-man.svg", "update_token_image": False}),
            ("spawn_tokens", {"spawns": [{"actor": "Smoke Test Scout", "count": 1, "x": 1000, "y": 1000, "hidden": True, "name": "Smoke Scout"}]}),
            ("update_token_hp", {"token_name_or_id": "Smoke Scout", "new_hp": 8}),
            ("manage_combat", {"action": "create_encounter", "combatant_queries": ["Smoke Scout"], "roll_npc_initiative": False}),
            ("import_from_compendium", {"pack_id": "", "document_id": "", "target_actor_name_or_id": ""}),
            ("create_or_update_journal", {"journal_name": "MCP Smoke Log", "page_title": "Run", "html_content": "<p>OK</p>", "folder_name": ""}),
            ("create_and_roll_table", {"name": "MCP Smoke Table", "entries": ["Entry A", "Entry B"], "formula": "", "roll_now": False, "description": "Smoke test"}),
            ("upsert_faction", {"name": "MCP Smoke Faction", "ranks": [], "options": {"description": "Smoke test"}}),
            ("manage_compendium_pack", {"action": "create", "pack_id_or_label": "MCP Smoke Pack", "document_type": "Item", "slug": "mcp-smoke-pack", "locked": False, "ownership": {"PLAYER": "OBSERVER"}}),
            ("update_compendium_entries", {"pack_id": "world.mcp-smoke-pack", "documents_to_add": [{"name": "Smoke Pack Blade", "type": "weapon", "system": {"damage": "1d8+1"}}], "world_documents_to_export": ["Smoke Test Dagger"]}),
            ("update_compendium_entries", {"pack_id": "world.mcp-smoke-pack", "documents_to_update": [{"query": "Smoke Pack Blade", "new_name": "Smoke Pack Blade +1"}], "documents_to_remove": ["Smoke Test Dagger"]}),
            ("manage_compendium_pack", {"action": "update", "pack_id_or_label": "world.mcp-smoke-pack", "locked": False, "ownership": {"PLAYER": "NONE"}}),
            ("manage_compendium_pack", {"action": "delete", "pack_id_or_label": "world.mcp-smoke-pack"}),
            ("upsert_faction", {"name": "Smoke Test Syndicate", "pack_id": "world.mcp-smoke-factions", "ranks": [{"name": "Outcast", "minScore": -5, "description": "Hostile"}, {"name": "Neutral", "minScore": 0, "description": "Unaligned"}, {"name": "Trusted", "minScore": 10, "description": "Ally"}], "options": {"pack_label": "MCP Smoke Factions", "summary": "Smoke test summary", "description": "<p>Smoke test faction</p>"}}),
            ("manage_compendium_pack", {"action": "delete", "pack_id_or_label": "world.mcp-smoke-factions"}),
            ("create_scene", {"name": "MCP Smoke Scene", "width": 2000, "height": 1500, "grid": {"type": "square", "size": 100}, "lighting": {"darkness": 0.25}, "options": {"activate": False}, "elements": {"walls": [{"c": [200, 200, 800, 200], "preset": "wall"}], "lights": [{"x": 500, "y": 500, "bright": 20, "dim": 40, "color": "#ff9933", "animation_type": "torch"}]}}),
            ("update_scene", {"scene_name_or_id": "MCP Smoke Scene", "grid": {"distance": 10, "units": "ft"}, "lighting": {"darkness": 0.5}, "options": {"activate": False, "stop_all_playlists": False}}),
            ("update_scene_elements", {"scene_name_or_id": "MCP Smoke Scene", "add": {"walls": [{"c": [800, 200, 1000, 200], "preset": "door"}], "drawings": [{"x": 300, "y": 300, "width": 200, "height": 80, "text": "1A. Entry"}]}}),
            ("get_scene", {"scene_name_or_id": "MCP Smoke Scene", "include": ["walls", "drawings"]}),
            ("delete_scene", {"scene_name_or_id": "MCP Smoke Scene", "allow_active": False}),
        ]
        for tool_name, tool_args in mutation_calls:
            step_call(f"tool:{tool_name}", "tools/call", {"name": tool_name, "arguments": tool_args})
    else:
        print("[INFO] Skipping mutating tools (pass --include-mutations to run write/world-mutating tools).")

    print(f"[SUMMARY] Failures: {failures}")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())