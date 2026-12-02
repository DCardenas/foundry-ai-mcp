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
- `FOUNDRY_OAUTH_CLIENT_ID` / `FOUNDRY_OAUTH_CLIENT_SECRET` — OAuth client credentials used during authorization/token exchange.

## Authentication & Transport

- **OAuth 2.0 Endpoints:**
  - `GET /.well-known/oauth-authorization-server` (and `/mcp` variant)
  - `GET /.well-known/oauth-protected-resource` (and `/mcp` variant)
  - `GET /authorize` (authorization code flow with PKCE `S256` and `plain` support)
  - `POST /token` (`authorization_code` and `refresh_token` grants; supports `client_secret_post` and `client_secret_basic`)
- **Token Storage:** Runtime token files (`oauth_tokens.json`, `oauth_refresh_tokens.json`) are stored locally on disk and should be gitignored.
- **ASGI Middleware (`McpAsgiMiddleware`):** Validates `Authorization: Bearer <token>` on `/mcp` when auth is enabled, returns `405` on `GET /mcp`, and normalizes `Accept` headers to `application/json, text/event-stream` for stateless Streamable HTTP (`stateless_http=True`, `json_response=True`).

## Exposed MCP Tools

- **Scene & Combat:** `list_scenes`, `get_active_scene`, `get_scene_details`, `capture_scene_snapshot`, `create_scene`, `update_scene`, `update_scene_elements`, `delete_scene`, `set_scene_atmosphere`, `spawn_tokens`, `get_combat_tracker`, `manage_combat`
- **Actors & Items:** `list_actors`, `get_actor_details`, `create_actor`, `update_actor`, `update_actor_items`, `set_actor_portrait`, `update_token_hp`, `create_item`, `create_faction`
- **Compendiums & Journals:** `list_compendiums`, `create_compendium_pack`, `update_compendium_pack`, `update_compendium_entries`, `upsert_faction_compendium`, `delete_compendium_pack`, `search_compendium`, `import_from_compendium`, `list_journals`, `read_journal`, `create_or_update_journal`
- **Rolls, Tables & Chat:** `roll_dice`, `create_and_roll_table`, `send_chat_message`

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
  curl -s [http://127.0.0.1:3000/health](http://127.0.0.1:3000/health)
  ```
