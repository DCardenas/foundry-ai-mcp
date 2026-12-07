# Foundry VTT MCP Server

Model Context Protocol (MCP) server and HTTP command bridge connecting MCP clients to a live **Foundry Virtual Tabletop (v14, D&D 5e)** world via a GM browser module (`main.js`).

## Architecture & Stack

- **MCP Server & Bridge (`server.py`):** Python ASGI service running under `systemd` (`foundry-mcp.service`), listening on a configurable MCP port (default `8000`) and an internal Foundry bridge port (default `3000`).
- **Frameworks & Libraries:** `MCPServer` (`mcp.server.mcpserver`), `TransportSecuritySettings`, `uvicorn`, `starlette`, and `aiohttp` (used for both the bridge HTTP server and async image fetching).
- **Reverse Proxy & TLS:** Placed behind an HTTPS reverse proxy forwarding public traffic to the MCP service port.
- **Foundry VTT Integration:** Foundry VTT v14 (`dnd5e`) with a GM browser module polling `/poll` (~15s long-poll) and posting command results back to `/result`.

## Configuration & Environment Variables

Configure via environment variables or a local `.env` file (do not commit `.env` or token files):

- `MCP_HOST` / `MCP_PORT` — Bind host and port for the MCP ASGI server (default `8000`).
- `FOUNDRY_BRIDGE_HOST` / `FOUNDRY_BRIDGE_PORT` — Bind host and port for the internal Foundry bridge (default `3000`).
- `PUBLIC_BASE_URL` — Public HTTPS base URL of the server (e.g., `https://your-domain.example`).
- `FOUNDRY_OAUTH_CLIENT_ID` / `FOUNDRY_OAUTH_CLIENT_SECRET` — OAuth client credentials used during authorization/token exchange (the server warns if the built-in default secret is used).
- `OAUTH_ALLOWED_REDIRECT_URIS` — Comma-separated redirect URIs `/authorize` may redirect to (exact match, or prefix ending in `*`). For Gemini custom MCP connectors, e.g. `https://vertexaisearch.cloud.google.com/oauth-redirect,https://gemini.google.com/*`. If unset, any URI is allowed and each one is logged so you can add it.
- `OAUTH_REQUIRE_PKCE` — Set to `1` to require PKCE `code_challenge` on `/authorize` (default `0` so confidential Gemini clients without PKCE enabled keep working; when `code_challenge` _is_ sent, PKCE verification is always enforced).
- `FOUNDRY_BRIDGE_TOKEN` — Shared secret required as `X-Bridge-Token` on `/poll`, `/result`, and `/health`. Paste the same value into **Game Settings → Configure Settings → AI Game Master Companion → MCP Bridge Token** in the GM's browser (stored client-side only).
- `FOUNDRY_BRIDGE_ALLOWED_ORIGINS` — Comma-separated browser origins (exact or `scheme://host:*` port wildcards) allowed to call the bridge. Defaults to `PUBLIC_BASE_URL`, `http://<FOUNDRY_BRIDGE_HOST>:*`, `http://localhost:*`, and `http://127.0.0.1:*`.
- `FOUNDRY_BRIDGE_BATCH_SIZE` — Max commands returned per `/poll?batch=1` (default `10`).
- `MAX_IMAGE_BYTES` — Size cap for server-side image downloads (default 15 MB).
- `IMAGE_FETCH_ALLOW_PRIVATE` — Set to `1` to allow image URLs on private/LAN addresses (blocked by default for SSRF protection).
- `SNAPSHOT_URL_PREFIX` — Public URL path prefix for temporary scene snapshots (default `/mcp/snapshots`; `/snapshots/{file}` is also served as an alias).

## Authentication & Transport

- **OAuth 2.0 Endpoints:**
  - `GET /.well-known/oauth-authorization-server` (and `/mcp` variant)
  - `GET /.well-known/oauth-protected-resource` (and `/mcp` variant)
  - `GET /authorize` (authorization code flow; PKCE required, `S256` recommended; `redirect_uri` validated against `OAUTH_ALLOWED_REDIRECT_URIS`)
  - `POST /token` (`authorization_code` and `refresh_token` grants; supports `client_secret_post` and `client_secret_basic`; codes are bound to `client_id` and `redirect_uri`)
- **Token Storage:** Runtime token files (`oauth_tokens.json`, `oauth_refresh_tokens.json`) are stored locally on disk and should be gitignored.
- **ASGI Middleware (`McpAsgiMiddleware`):** Validates `Authorization: Bearer <token>` on `/mcp` when auth is enabled, returns `405` on `GET /mcp`, and normalizes `Accept` headers to `application/json, text/event-stream` for stateless Streamable HTTP (`stateless_http=True`, `json_response=True`).

## Exposed MCP Tools & Resources

- **Scene & Combat:** `list_scenes`, `get_scene`, `analyze_scene_layout`, `search_fa_tokens`, `capture_scene_snapshot`, `create_scene`, `update_scene`, `update_scene_elements`, `delete_scene`, `spawn_tokens`, `get_combat_tracker`, `manage_combat`
- **Actors & Items:** `list_actors`, `get_actor_details`, `create_actor`, `update_actor`, `update_actor_items`, `set_actor_portrait`, `update_token_hp`, `create_item`, `upsert_faction`
- **Compendiums & Journals:** `list_compendiums`, `manage_compendium_pack`, `update_compendium_entries`, `search_compendium`, `import_from_compendium`, `list_journals`, `read_journal`, `create_or_update_journal`
- **Rolls, Tables & Chat:** `roll_dice`, `create_and_roll_table`, `send_chat_message`
- **Reference (`@mcp.tool` + `@mcp.resource`):** `get_reference` (for Gemini and clients without MCP Resources), `foundry://reference/dnd5e-schemas`, `foundry://reference/scene-elements`
- **Prompts (`@mcp.prompt`):** `prep_encounter`, `session_recap`

Every tool declares MCP `ToolAnnotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`), failures are returned with `isError=true`, and `optimize_schemas_for_gemini(mcp)` strips Pydantic `title` and unwraps nullable `anyOf` (while preserving `additionalProperties`) from `tools/list` for clean Gemini function calling.

## Bridge Execution Model

- The GM module long-polls `/poll?batch=1` and receives up to `FOUNDRY_BRIDGE_BATCH_SIZE` commands at once.
- Read-only commands run concurrently; mutating commands run one at a time in arrival order.
- Only the active GM (`game.users.activeGM`) consumes commands, so multiple GM tabs don't split the queue.
- Commands expire with their tool timeout and are never executed after the MCP call has already failed.

## OBS Recording & Streaming Indicator

The GM browser module also includes a compact OBS status badge stacked above the MCP Bridge pill (visible to GMs only). It connects directly from the GM's browser to OBS Studio's built-in **obs-websocket v5** server (`ws://127.0.0.1:4455`), displaying real-time recording status (with an active elapsed timer), Twitch/streaming `LIVE` status, and one-click **Start** / confirmed **Stop** recording controls.

**Setup:**
1. In OBS Studio (v28+), open **Tools → WebSocket Server Settings** and check **Enable WebSocket server** (default port `4455`).
2. In Foundry VTT, open **Game Settings → Configure Settings → AI Game Master Companion** and configure **OBS Status Indicator**, **OBS WebSocket URL**, and (if enabled in OBS) **OBS WebSocket Password** (stored client-side in your browser only).

## Operations & Troubleshooting

- **Service Logs (filtering out poll traffic):**
  ```bash
  sudo journalctl -u foundry-mcp.service -f | grep -v "GET /poll"
  ```
- **Restart Service**
  ```bash
  sudo systemctl restart foundry-mcp.service
  ```
- **Bridge Health Check**
  ```bash
  curl -s -H "X-Bridge-Token: $FOUNDRY_BRIDGE_TOKEN" http://127.0.0.1:3000/health
  ```
