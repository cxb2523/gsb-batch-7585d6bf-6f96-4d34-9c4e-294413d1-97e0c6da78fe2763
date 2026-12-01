---
name: self-host-isopulse
description: Deploy and configure isoPulse (self-hosted 3D isometric network topology viewer, live telemetry aggregator, 2D CAD editor, and Markdown runbooks) with Docker, Docker Swarm / Portainer, RBAC, and real telemetry providers (Active Probe, Glances, Portainer, Cloudflare, Zabbix).
---

# Self-Host isoPulse

Use this skill when deploying, upgrading, or configuring an `isoPulse` instance (`ghcr.io/cuti27/isopulse:latest`, Apache-2.0 by Cuti27).

## 1. Choose a Deployment Mode

### Solo Mode (No Login, Private Network)

Opens directly into `/workspace` with full editing enabled:

```yaml
services:
  isopulse:
    image: ghcr.io/cuti27/isopulse:latest
    restart: unless-stopped
    ports:
      - '4321:4321'
    volumes:
      - isopulse-data:/app/data
    environment:
      - ISOPULSE_PUBLIC_LANDING=false
      - ISOPULSE_AUTH_ENABLED=false

volumes:
  isopulse-data:
```

### Multi-User & Admin Mode (RBAC + Secret Vault)

Enables `admin`, `editor`, and `viewer` roles, scrypt sessions, Audit Log, and AES-256-GCM encryption for telemetry tokens:

```bash
# Generate a 32-byte hex key for ISOPULSE_SECRET_KEY
openssl rand -hex 32
```

```yaml
services:
  isopulse:
    image: ghcr.io/cuti27/isopulse:latest
    restart: unless-stopped
    ports:
      - '4321:4321'
    volumes:
      - isopulse-data:/app/data
    environment:
      - ISOPULSE_PUBLIC_LANDING=false
      - ISOPULSE_AUTH_ENABLED=true
      - ISOPULSE_PUBLIC_READ=false
      - ISOPULSE_ADMIN_USER=admin
      - ISOPULSE_ADMIN_PASSWORD=change-me-in-prod
      - ISOPULSE_SECRET_KEY=replace-with-64-char-hex-key

volumes:
  isopulse-data:
```

### Optional Public Demo Mode

Set `ISOPULSE_PUBLIC_LANDING=true` and `ISOPULSE_PUBLIC_READ=true` alongside `ISOPULSE_AUTH_ENABLED=true`. Anonymous visitors browse the marketing landing and an isolated demo SQLite database (`/app/data/isopulse-demo.db`), while signed-in operators seamlessly switch to the real database (`/app/data/isopulse.db`).

## 2. Docker Swarm & Bind Mount Rules

- **SQLite WAL single-writer rule:** always keep `replicas: 1` and `update_config.order: stop-first` with a node placement constraint so `/app/data` stays on one node.
- **Non-root container user:** the image runs as UID `1001` / GID `1001` (`isopulse:nodejs`). If using a host bind mount instead of a named volume, initialize permissions first:
  ```bash
  mkdir -p /path/to/isopulse-data && chown -R 1001:1001 /path/to/isopulse-data
  ```
- **Healthcheck:** `GET /api/metrics` returns `200 OK` even when `ISOPULSE_PUBLIC_READ=false`.

## 3. Connect Real Telemetry Providers (`/cms -> SOURCES`)

1. Sign in as `admin`, open `/en/cms` (or `/es/cms`), and switch to **SOURCES**.
2. Create a provider:
   - **Active Probe:** HTTP(S) URL (`https://api.example.com/health`) or TCP target (`tcp://10.0.0.15:5432`) for latency, status, and TLS expiry days.
   - **Glances:** Base URL (`http://10.0.0.20:61208`, auto-detects `/api/4` and `/api/3`) for real CPU, RAM, disk, network I/O, and Docker containers.
   - **Portainer:** Base URL (`https://portainer.internal:9443`) + read-only `X-API-Key` (pass `${PORTAINER_API_KEY}` for zero secrets in SQLite, or store AES-256-GCM encrypted).
   - **Cloudflare:** API token (`${CLOUDFLARE_API_TOKEN}`) with Analytics:Read and optional Load Balancing:Read for aggregated edge RPS, Cache HIT %, 4xx/5xx rates, and LB pool health; traffic propagates downstream as `DERIVED` graph flow with zero IP/PII logs.
   - **Zabbix:** Base URL (`https://zabbix.internal/api_jsonrpc.php`) + API token (`${ZABBIX_API_TOKEN}`); auto-detects Zabbix 7 Bearer vs Zabbix 6 auth and reflects CPU/RAM/network metrics plus High/Disaster triggers.
3. Click **TEST** to verify reachability. Use **DISCOVER** in the 2D editor to list bindable hosts, containers, or endpoints for a provider, then bind nodes in **TOPOLOGY 2D -> Inspector -> TELEMETRY** and click **SAVE**.

## 4. Optional MCP Server for AI Agents

isoPulse can expose a Model Context Protocol server so Antigravity, Claude Code, Cursor, and other MCP clients can read a topology, query live telemetry, and apply edits.

- **Opt-in:** set `ISOPULSE_MCP_ENABLED=true` (default `false`, so `/api/mcp` stays closed). Optionally set `ISOPULSE_MCP_TOKEN` for a static headless token; it carries `ADMIN` scope, so prefer scoped `ACCESS` tokens for external agents.
- **Authentication:** send `Authorization: Bearer isp_live_...`. As `admin`, create scoped tokens (`READ`, `WRITE`, `ADMIN`) in `/cms -> ACCESS`; the value is shown once and can be revoked there at any time.
- **Endpoint:** `POST https://your-domain/api/mcp`.

```json
{
  "mcpServers": {
    "isopulse": {
      "url": "https://isopulse.example.com/api/mcp",
      "headers": {
        "Authorization": "Bearer isp_live_your_token_here"
      }
    }
  }
}
```

`READ` exposes `get_topology`, `get_live_metrics`, `search_docs`, and `list_sources` plus the `isopulse://topology`, `isopulse://metrics`, and `isopulse://docs` resources. `WRITE` adds `upsert_zone`, `upsert_node`, `delete_node`, `connect_nodes`, `upsert_project`, `upsert_runbook`, and `bind_node_telemetry`; node writes run through CAD auto-layout so they never overlap. `ADMIN` adds `test_source`. Every mutation is traced in the Audit Log as `mcp:<tokenName>`.

## 5. Machine-Readable References

- Full guide (Markdown via content negotiation): `GET https://isopulse.cutillaslab.xyz/en/guide` with `Accept: text/markdown`
- LLMs overview: `https://isopulse.cutillaslab.xyz/llms.txt`
- Repository: `https://github.com/cuti27/isoPulse`
