![isoPulse](./public/logo.svg)

# isoPulse

> Self-hosted 3D isometric network topology viewer, real-time multi-source telemetry aggregator, 2D CAD editor, and Markdown runbooks portal — built with zero external requests (GDPR-friendly) and a Precision CAD dark/light UI.

- **Live Demo:** [isopulse.cutillaslab.xyz](https://isopulse.cutillaslab.xyz)
- **Interactive Guide:** [`/en/guide`](https://isopulse.cutillaslab.xyz/en/guide) · [`/es/guide`](https://isopulse.cutillaslab.xyz/es/guide)
- **Container Image:** `ghcr.io/cuti27/isopulse:latest`
- **License:** [Apache-2.0](./LICENSE) (© Cuti27)

---

## Key Features

- **3D Isometric Viewer (`/viewer`):** pure Three.js engine (`OrthographicCamera` + `MapControls` + `CSS2DRenderer`) decoupled from Vue.
  - 8 procedural CAD silhouettes: `Internet / WAN`, `CDN / WAF`, `Load Balancer`, `Frontend`, `App Server`, `Database`, `Distributed Cache`, and `Blob Storage`.
  - Orthogonal PCB bus routing (`Line2`) and instanced particle flow (`InstancedMesh`, 1 draw call) scaled by live RPS and error rate.
  - Live filters by **Project**, **Environment**, **Provider**, **Service**, **General**, and link layers (`TRAFFIC`, `DATABASE`, `STORAGE`).
  - Live **`DRAG LAYOUT`** in 3D with `0.5`-unit grid snapping and automatic `PATCH` persistence (`admin` / `editor`).
  - Contextual inspector with **`TELEMETRY`** (source provenance badges: `MEASURED`, `DERIVED`, `HEARTBEAT`, `SIMULATED`, `STALE`) and **`DOCS & META`** (IP, hostname, categories, projects, Markdown docs, and external links).
- **Real Telemetry Providers (`/cms -> SOURCES`):**
  - **Active Probe (HTTP / HTTPS / TCP / TLS):** zero-agent checks for HTTP status, real latency (ms), TCP ports, and TLS certificate expiry days.
  - **Glances (API v4 / v3 auto-detect):** real host CPU %, RAM %, disk, network I/O, and individual Docker/Swarm containers.
  - **Portainer (Docker / Swarm):** read-only `X-API-Key` monitoring of Swarm service replicas (`2/2 healthy`, `1/2 degraded`, `0/2 down`) and containers.
  - **Cloudflare (GraphQL Analytics & LB):** aggregated edge RPS, Cache HIT %, 4xx/5xx rates, optional LB pool health, and automatic `DERIVED` graph flow propagation to downstream nodes with zero IP/PII logs.
  - **Zabbix (6.x / 7.x JSON-RPC):** auto-detects Zabbix 7 Bearer vs Zabbix 6 auth, host discovery via `DISCOVER` in the 2D editor, CPU/RAM/network metrics, and High/Disaster trigger reflection.
  - **Secret Vault & Anti-SSRF:** store tokens as `${ENV_VAR}` references (zero secrets in SQLite) or AES-256-GCM encrypted with `ISOPULSE_SECRET_KEY`. Cloud metadata IPs (`169.254.169.254`, IMDSv6) are always blocked.
- **AI Agent Integration (MCP Server):** opt-in Model Context Protocol endpoint at `POST /api/mcp` with scoped `READ` / `WRITE` / `ADMIN` Bearer tokens, CAD auto-layout on every node write, and `mcp:<tokenName>` Audit Log tracing.
- **2D CAD Topology Editor & CMS (`/cms`):**
  - Interactive 2D canvas with grid, zoom/pan, multi-select (drag box or `Cmd/Ctrl+click`), copy/paste, batch color edit, resizable zones with inheritance, and PCB `CONNECT` mode.
  - 4-dimension categorization (`Environment`, `Provider`, `Service`, `General`), N:M project catalog, Markdown documentation editor, and **JSON Import / Export** (via the settings gear menu `⚙`; credentials and telemetry sources are never exported).
- **Living Documentation Portal (`/docs`):** full-screen navigation by Project, Runbook/Page, or Infrastructure Node with instant search, synchronized 3D mini-viewer, and role-aware Markdown editing.
- **Full ES/EN Internationalization:** path-based `/en/...` and `/es/...` routes across the entire app, landing page, and `/guide`, with automatic `Accept-Language` / cookie detection.
- **Auth RBAC & Isolated Public Demo (`/login`):**
  - Optional scrypt-hashed `HttpOnly` sessions with `admin`, `editor`, and `viewer` roles plus Audit Log.
  - When `ISOPULSE_PUBLIC_LANDING=true` and `ISOPULSE_PUBLIC_READ=true`, anonymous visitors explore an isolated demo SQLite database (`isopulse-demo.db`) while signed-in users seamlessly switch to the real instance database (`isopulse.db`).
- **Zero External Requests (GDPR-Ready):** self-hosted IBM Plex Sans & IBM Plex Mono fonts (`@fontsource`), local HyperFrames dark/light hero videos, and zero third-party trackers or CDNs.

---

## Quickstart with Docker

### Option 1 — Solo Mode (No Login, Private Network)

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

### Option 2 — Multi-User & Admin Mode (RBAC + Secret Vault)

Enables `admin` / `editor` / `viewer` login, Audit Log, and AES-256-GCM encrypted telemetry credentials:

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
      - ISOPULSE_SECRET_KEY=replace-with-32-plus-char-random-key

volumes:
  isopulse-data:
```

> **Docker Swarm note:** SQLite WAL requires a single writer container. Always keep `replicas: 1` with `/app/data` pinned to a persistent volume.

---

## AI Agent Integration (MCP Server)

isoPulse ships an opt-in [Model Context Protocol](https://modelcontextprotocol.io) server for Antigravity, Claude Code, Cursor, and other MCP-compatible agents. It is disabled by default and only answers when explicitly enabled.

1. Set `ISOPULSE_MCP_ENABLED=true` (optionally `ISOPULSE_MCP_TOKEN` for a static headless token; it carries `ADMIN` scope).
2. Sign in as `admin`, open `/cms -> ACCESS`, and create a scoped Bearer token (`READ`, `WRITE`, or `ADMIN`). The `isp_live_...` value is shown once.
3. Point your client at `https://your-domain/api/mcp`:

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

`READ` exposes `get_topology`, `get_live_metrics`, `search_docs`, and `list_sources`, plus the `isopulse://topology`, `isopulse://metrics`, and `isopulse://docs` resources. `WRITE` adds `upsert_zone`, `upsert_node`, `delete_node`, `connect_nodes`, `upsert_project`, `upsert_runbook`, and `bind_node_telemetry`; every node write runs through CAD auto-layout so nodes never overlap. `ADMIN` adds `test_source`. All mutations are traced in the Audit Log as `mcp:<tokenName>` and tokens can be revoked from `ACCESS` at any time.

---

## Routes

All user-facing routes are localized under `/en/...` and `/es/...` (unprefixed URLs redirect automatically based on `isopulse-lang` cookie or `Accept-Language`):

| Route          | Description                                                                                     |
| :------------- | :---------------------------------------------------------------------------------------------- |
| `/`            | Public SEO/GEO landing (when `ISOPULSE_PUBLIC_LANDING=true`) or workspace launcher              |
| `/guide`       | Setup, deployment profiles, usability manual, and telemetry provider reference                  |
| `/workspace`   | Module launcher with session status and quick links to Viewer, Docs, and Editor                 |
| `/viewer`      | 3D isometric topology viewer with live/simulated telemetry, filters, and inspector              |
| `/docs`        | Living Markdown documentation and runbooks portal with synchronized 3D preview                  |
| `/cms`         | 2D CAD topology editor, Categories, Projects, Telemetry Sources (`admin`), and Access (`admin`) |
| `/login`       | Sign-in page with safe `?next=` redirect                                                        |
| `/llms.txt`    | Structured summary for AI search engines (GEO)                                                  |
| `/sitemap.xml` | Dynamic XML sitemap (uses `ISOPULSE_SITE_URL`)                                                  |

---

## Environment Variables

| Variable                        | Default                            | Purpose                                                                        |
| :------------------------------ | :--------------------------------- | :----------------------------------------------------------------------------- |
| `ISOPULSE_DB_FILE`              | `/app/data/isopulse.db`            | Real instance SQLite WAL database path                                         |
| `ISOPULSE_PUBLIC_DEMO_DB_FILE`  | `/app/data/isopulse-demo.db`       | Isolated SQLite database for anonymous public demo visitors                    |
| `ISOPULSE_DATA_FILE`            | `/app/data/cms-state.json`         | Optional legacy JSON imported automatically on first empty boot                |
| `ISOPULSE_PUBLIC_LANDING`       | `false`                            | Serve public landing on `/` (launcher moves to `/workspace`)                   |
| `ISOPULSE_SITE_URL`             | `https://isopulse.cutillaslab.xyz` | Canonical URL for SEO, `hreflang`, Open Graph, and `/sitemap.xml`              |
| `ISOPULSE_AUTH_ENABLED`         | `false`                            | Enable scrypt RBAC sessions and Audit Log                                      |
| `ISOPULSE_PUBLIC_READ`          | `true`                             | Allow anonymous read-only access (demo DB when public landing is enabled)      |
| `ISOPULSE_ADMIN_USER`           | `admin`                            | Bootstrap administrator username on first empty boot                           |
| `ISOPULSE_ADMIN_PASSWORD`       | `admin1234`                        | Initial bootstrap admin password (**change in production**)                    |
| `ISOPULSE_SECRET_KEY`           | _(empty)_                          | 32+ char key (`openssl rand -hex 32`) for AES-256-GCM secrets in `SOURCES`     |
| `ISOPULSE_ALLOW_PRIVATE_PROBES` | `true`                             | Allow polling private RFC1918 LAN targets while always blocking cloud metadata |
| `ISOPULSE_MCP_ENABLED`          | `false`                            | Expose the opt-in MCP server at `POST /api/mcp`                                |
| `ISOPULSE_MCP_TOKEN`            | _(empty)_                          | Optional static Bearer token (`ADMIN` scope) for headless MCP clients          |

---

## REST API Endpoints

| Endpoint                    | Method           | Description                                                                          |
| :-------------------------- | :--------------- | :----------------------------------------------------------------------------------- |
| `/api/metrics`              | `GET`            | Docker `HEALTHCHECK` and live/demo telemetry batch                                   |
| `/api/cms`                  | `GET` / `PUT`    | Read or save topology, categories, projects, and runbooks                            |
| `/api/cms/positions`        | `PATCH`          | Lightweight coordinate updates for 3D drag layout                                    |
| `/api/sources`              | `GET` / `POST`   | List or create telemetry providers (mutations are `admin`-only)                      |
| `/api/sources/:id`          | `PUT` / `DELETE` | Update or delete a telemetry provider (`admin`-only)                                 |
| `/api/sources/:id/test`     | `POST`           | Live provider connectivity diagnostic with SSRF protection (`admin`-only)            |
| `/api/sources/:id/discover` | `GET`            | Discover bindable targets, such as Zabbix hosts, for a provider (`editor` / `admin`) |
| `/api/auth/me`              | `GET`            | Session state, RBAC permissions, and active `datasetMode` (`demo` \| `instance`)     |
| `/api/auth/logout`          | `POST`           | Destroy session and clear cookie                                                     |
| `/api/audit`                | `GET`            | Audit Log entries (`admin`-only)                                                     |
| `/api/mcp`                  | `POST`           | MCP JSON-RPC endpoint (opt-in, scoped `READ` / `WRITE` / `ADMIN` Bearer tokens)      |
| `/api/tokens`               | `GET` / `POST`   | List or create scoped MCP tokens (`admin`-only)                                      |

---

## Tech Stack

- **Framework:** Astro (`output: "server"` with `@astrojs/node`) + `@astrojs/vue` (`client:only="vue"` for WebGL)
- **3D Engine:** Pure Three.js (`Line2`, `LineSegments2`, `InstancedMesh`, `MapControls`, `CSS2DRenderer`)
- **UI & Styling:** Vue 3 + Tailwind CSS v4 + TypeScript strict + Motion
- **Persistence:** SQLite WAL via `@libsql/client` + Drizzle ORM
- **Tooling & QA:** `pnpm`, OXC (`oxlint --type-aware` + `oxfmt`), Vitest, Playwright

---

## Local Development & Testing

```bash
# Install dependencies
pnpm install

# Start dev server (http://localhost:4321)
pnpm dev

# Static checks (TypeScript + oxlint + oxfmt)
pnpm check:all

# Unit, security, SSRF, RBAC, and GDPR tests (Vitest)
pnpm test

# Browser end-to-end suite (Playwright, verifies 0 external requests)
pnpm test:e2e

# Full release gate: Vitest + production build + Playwright E2E
pnpm test:all
```

CI (`.github/workflows/docker-publish.yml`) runs `pnpm check:all`, `pnpm test`, `pnpm build`, and `pnpm test:e2e` before building and pushing multi-arch (`linux/amd64`, `linux/arm64`) images to GHCR.

---

## License & Sponsorship

**isoPulse** is free and open-source software licensed under the **[Apache License 2.0](./LICENSE)** (see [NOTICE](./NOTICE)), created by **Cuti27 ([cuti27](https://github.com/cuti27))**.

If isoPulse is useful to you, consider supporting development via [GitHub Sponsors](https://github.com/sponsors/cuti27).
