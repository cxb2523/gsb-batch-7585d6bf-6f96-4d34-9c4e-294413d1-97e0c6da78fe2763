import type { Locale } from './index';

function byLocale<T>(en: T, es: T): Record<Locale, T> {
  return { en, es };
}

export const mcpClientConfig = `{
  "mcpServers": {
    "isopulse": {
      "url": "https://isopulse.example.com/api/mcp",
      "headers": {
        "Authorization": "Bearer isp_live_your_token_here"
      }
    }
  }
}`;

export const guideCopy = byLocale(
  {
    metaTitle: 'isoPulse Guide — Setup, Usability Manual & Telemetry Providers',
    metaDescription:
      'Complete isoPulse guide: single-user and multi-user Docker setups, 2D CAD editor, 3D viewer, Markdown runbooks, real telemetry providers, and environment reference.',
    navGuide: 'GUIDE',
    kicker: 'ISOPULSE // SETUP & USABILITY MANUAL',
    title: 'Documentation & Self-Hosting Guide',
    subtitle:
      'Separate quickstart setups for solo and multi-user deployments, a hands-on manual for every module, and full telemetry provider guides.',
    tocTitle: 'SECTIONS',
    ctaViewer: 'TRY 3D DEMO ->',
    ctaWorkspace: 'WORKSPACE',
    copyLabel: 'Copy to clipboard',
    copiedLabel: 'Copied',
    sections: {
      solo: {
        num: '01',
        id: 'solo',
        title: 'Quickstart: Solo Mode (No Login)',
        lead: 'Ideal when only you access isoPulse inside a private LAN or personal server. Authentication is disabled and the app opens straight into /workspace with full editing enabled.',
        steps: [
          'Save the docker-compose.yml below in an empty folder (or run the single-line docker run command).',
          'Start the container — SQLite WAL initializes automatically inside the /app/data volume.',
          'Open http://localhost:4321 and start mapping your infrastructure immediately without creating accounts.',
        ],
        composeTitle: 'docker-compose.yml — Solo Mode',
        dockerRunLabel: 'QUICK ONE-LINER (DOCKER RUN)',
        tip: 'Keep this mode bound to localhost or your private network. If you ever expose isoPulse to a team or the internet, switch to Section 02 (Multi-User & Admin).',
      },
      team: {
        num: '02',
        id: 'team',
        title: 'Multi-User & Admin Setup (RBAC)',
        lead: 'Enable scrypt-hashed sessions, role-based access control (ADMIN, EDITOR, VIEWER), and the Audit Log for teams or internet-facing instances.',
        steps: [
          'Generate a 32+ character random key for ISOPULSE_SECRET_KEY so telemetry credentials can be encrypted with AES-256-GCM.',
          'Set ISOPULSE_AUTH_ENABLED=true, ISOPULSE_PUBLIC_READ=false (private instance), and a strong ISOPULSE_ADMIN_PASSWORD for the first boot.',
          'Sign in at /en/login as admin, then open /cms -> ACCESS to create additional ADMIN, EDITOR, or VIEWER accounts.',
        ],
        secretGenLabel: 'GENERATE A 32-BYTE SECRET KEY',
        composeTitle: 'docker-compose.yml — Multi-User & Admin',
        rolesTitle: 'RBAC PERMISSIONS',
        roles: [
          [
            'ADMIN',
            'Full topology editing, user management (ACCESS), telemetry providers (SOURCES), JSON import/export, and Audit Log.',
          ],
          [
            'EDITOR',
            'Edit 2D topology, projects, categories, Markdown runbooks, and live 3D drag layout.',
          ],
          ['VIEWER', 'Read-only access to the real instance 3D Viewer and Docs Portal.'],
        ],
        publicDemoNote:
          'Optional Public Demo Mode: set ISOPULSE_PUBLIC_LANDING=true and ISOPULSE_PUBLIC_READ=true to show the marketing landing and an isolated demo database to anonymous visitors while signed-in users see your real database. On Docker Swarm, always keep replicas: 1 with /app/data pinned to a persistent volume.',
      },
      editor: {
        num: '03',
        id: 'editor',
        title: 'Designing Topologies in the 2D Editor (/cms)',
        lead: 'Build and maintain your infrastructure map visually in TOPOLOGY 2D without editing JSON by hand.',
        steps: [
          {
            title: '1. Create Zones & Nodes',
            body: 'Add resizable zones (+ ZONE) for VPCs, clusters, or racks, then place nodes (+ NODE) using the 8 CAD silhouettes: Internet, CDN/WAF, Load Balancer, Frontend, App Server, Database, Cache, and Blob Storage.',
          },
          {
            title: '2. Multi-Select, Copy/Paste & Inheritance',
            body: 'Drag a selection box or Cmd/Ctrl+click to select multiple nodes. Move them together, batch-change colors, or copy/paste. Nodes placed inside a zone can inherit its accent color and categories.',
          },
          {
            title: '3. Connect Links with PCB Bus Routing',
            body: 'Switch to CONNECT mode, click a source node and a target node. Orthogonal shared PCB bus trunks route automatically so dense diagrams stay legible.',
          },
          {
            title: '4. Save & Backup (JSON Import / Export)',
            body: 'Click SAVE in the top bar to persist to SQLite WAL. Open the gear menu (⚙) -> DATA // JSON to export or import topology backups (telemetry secrets and providers are never exported).',
          },
        ],
      },
      organization: {
        num: '04',
        id: 'organization',
        title: 'Projects & 4-Dimension Categorization',
        lead: 'Tag your infrastructure once so both the 3D Viewer and Docs Portal filter cleanly on demand.',
        dimensions: [
          ['ENVIRONMENT', 'Production, Staging, Dev, DR — isolate live workloads from sandboxes.'],
          [
            'PROVIDER',
            'Cloudflare, AWS, Azure, DigitalOcean, On-Prem — track where each service runs.',
          ],
          ['SERVICE', 'CDN, API, Database, Cache, Storage — filter by architectural tier.'],
          ['GENERAL', 'OS, Docker, Kubernetes, Swarm, runtime tags — custom technical metadata.'],
        ],
        projectTip:
          'Projects in /cms -> PROJECTS use N:M relationships: a shared database or load balancer can belong to multiple projects and will appear whenever any of those projects is filtered.',
      },
      viewer: {
        num: '05',
        id: 'viewer',
        title: 'Operating the 3D Isometric Viewer (/viewer)',
        lead: 'Explore live architecture, isolate incidents, and fine-tune node positions directly in 3D.',
        items: [
          {
            title: 'Camera & Fit View',
            body: 'Drag to pan, scroll to zoom, click any node or link to open the contextual inspector, and click FIT VIEW (bottom-left) anytime to re-frame the visible topology.',
          },
          {
            title: 'Filters & Link Layers',
            body: 'Open FILTERS to slice by Project, any of the 4 category dimensions, or toggle link layers (TRAFFIC, DATABASE, STORAGE). Large zone frames shrink visually to wrap only the filtered nodes.',
          },
          {
            title: 'Live 3D Drag Layout',
            body: 'Admins and editors can toggle DRAG LAYOUT to move nodes or entire zones directly in 3D with 0.5-unit grid snapping and automatic PATCH saving.',
          },
          {
            title: 'LIVE vs SIMULATE & Honest Badges',
            body: 'Public demo visitors run in SIMULATE mode (including the 5xx incident simulator). Real authenticated instances start in LIVE mode and tag every metric transparently: MEASURED, DERIVED, HEARTBEAT, SIMULATED, or STALE (>90s).',
          },
        ],
      },
      docs: {
        num: '06',
        id: 'docs',
        title: 'Living Documentation & Runbooks (/docs)',
        lead: 'Keep operational knowledge attached to the exact servers and projects it describes.',
        points: [
          'Browse by Project, Runbook/Page, or individual Infrastructure Node with instant full-text search in the top bar.',
          'Every selection updates the embedded 3D mini-viewer automatically, filtering and fitting to the related nodes — click OPEN 3D -> to jump straight to the full viewer.',
          'Admins and editors can create (+ NEW RUNBOOK) and edit Markdown runbooks directly in /docs; anonymous visitors and viewers get a clean read-only portal.',
        ],
      },
      providers: {
        num: '07',
        id: 'providers',
        title: 'Telemetry Providers (/cms -> SOURCES)',
        lead: 'Replace simulated numbers with real infrastructure metrics. isoPulse polls your configured providers on the server, caches results, and feeds live status directly into the 3D Viewer.',
        workflowTitle: 'HOW TO CONNECT A PROVIDER (4 STEPS)',
        workflow: [
          'Open /cms -> SOURCES (admin only) and create a provider choosing Active Probe, Glances, Portainer, Cloudflare, or Zabbix.',
          'Click TEST to verify network reachability, authentication, and discovered targets.',
          'Switch to TOPOLOGY 2D, select a node, expand its TELEMETRY panel, and bind it to the source + target.',
          'Click SAVE, open /viewer, and verify the node switches to LIVE with MEASURED badges.',
        ],
        items: [
          {
            badge: 'NO AGENT // HTTP · TCP · TLS',
            title: 'Active Probe',
            summary:
              'Zero-install health checks for websites, reverse proxies, APIs, and TCP ports (databases, queues, SSH).',
            fields: [
              ['Base URL / Target', 'https://api.example.com/health  or  tcp://10.0.0.15:5432'],
              ['Credentials', 'Optional Bearer token or Basic auth for protected endpoints.'],
              [
                'Metrics Collected',
                'Up/down status, HTTP status code, real latency (ms), and TLS certificate days remaining.',
              ],
            ],
            snippetLabel: 'EXAMPLE TARGET URL',
            snippet: 'https://api.example.com/health',
          },
          {
            badge: 'HOST & CONTAINERS // API V4 & V3',
            title: 'Glances',
            summary:
              'Lightweight host monitor exposing a REST API. isoPulse auto-detects Glances /api/4 and /api/3 to read real server load and individual Docker containers.',
            fields: [
              ['Base URL', 'http://10.0.0.20:61208  (or https://glances.internal)'],
              [
                'Credentials',
                'Optional Basic Auth (username:password) if Glances runs with --password.',
              ],
              [
                'Metrics Collected',
                'CPU %, RAM %, disk usage, network I/O throughput, and per-container health.',
              ],
            ],
            snippetLabel: 'RUN GLANCES AGENT WITH DOCKER',
            snippet:
              'docker run -d --name glances --restart unless-stopped -p 61208:61208 -e GLANCES_OPT="-w" --pid host -v /var/run/docker.sock:/var/run/docker.sock:ro nicolargo/glances:latest',
          },
          {
            badge: 'DOCKER & SWARM // X-API-KEY',
            title: 'Portainer',
            summary:
              'Connects to your Portainer server using a read-only API token to track Swarm service replicas and standalone containers without touching Docker sockets from isoPulse.',
            fields: [
              [
                'Base URL',
                'https://portainer.internal:9443  (isoPulse calls /api/endpoints automatically)',
              ],
              [
                'Credentials',
                'Portainer Access Token sent as X-API-Key (store as ${PORTAINER_API_KEY} or vault-encrypted).',
              ],
              [
                'Metrics Collected',
                'Swarm service replicas (2/2 healthy, 1/2 degraded, 0/2 down) and container states.',
              ],
            ],
            snippetLabel: 'PASS TOKEN VIA ENV REFERENCE (ZERO SECRETS IN SQLITE)',
            snippet: '${PORTAINER_API_KEY}',
          },
          {
            badge: 'EDGE TRAFFIC // GRAPHQL + LB',
            title: 'Cloudflare',
            summary:
              'Reads aggregated edge analytics from the Cloudflare GraphQL API so CDN, WAF, and load balancer traffic appears on your topology without storing individual request logs, IPs, or PII.',
            fields: [
              [
                'Base URL',
                'https://api.cloudflare.com/client/v4  (zone and account IDs stay in your instance)',
              ],
              [
                'Credentials',
                'Cloudflare API token with Analytics:Read and, optionally, Load Balancing:Read (store as ${CLOUDFLARE_API_TOKEN}).',
              ],
              [
                'Metrics Collected',
                'Aggregated edge RPS, Cache HIT %, 4xx/5xx rates, and optional load balancer pool health.',
              ],
              [
                'Graph Propagation',
                'Traffic flows forward automatically as DERIVED metrics to every downstream node.',
              ],
            ],
            snippetLabel: 'PASS TOKEN VIA ENV REFERENCE (ZERO SECRETS IN SQLITE)',
            snippet: '${CLOUDFLARE_API_TOKEN}',
          },
          {
            badge: 'SERVERS & TRIGGERS // JSON-RPC 6.x & 7.x',
            title: 'Zabbix',
            summary:
              'Polls the Zabbix JSON-RPC API, auto-detecting Zabbix 7 Bearer tokens versus Zabbix 6 auth, and reflects host metrics plus active triggers directly on your 3D nodes.',
            fields: [
              ['Base URL', 'https://zabbix.internal  (JSON-RPC endpoint at /api_jsonrpc.php)'],
              [
                'Credentials',
                'Zabbix API token sent as a Bearer header on 7.x or through the classic auth field on 6.x (store as ${ZABBIX_API_TOKEN}).',
              ],
              [
                'Host Discovery',
                'Click DISCOVER in the 2D editor to list Zabbix hosts and bind one without typing IDs.',
              ],
              [
                'Metrics Collected',
                'CPU %, RAM %, and network throughput per host, plus High/Disaster trigger state.',
              ],
            ],
            snippetLabel: 'PASS TOKEN VIA ENV REFERENCE (ZERO SECRETS IN SQLITE)',
            snippet: '${ZABBIX_API_TOKEN}',
          },
        ],
        vaultTitle: 'SECRET VAULT & ANTI-SSRF PROTECTION',
        vaultBody:
          'You can store provider credentials in two safe ways: (1) write ${ENV_VAR_NAME} in the token field so isoPulse resolves it from container environment variables and stores zero secrets in SQLite, or (2) paste the secret directly and let isoPulse encrypt it at rest with AES-256-GCM using ISOPULSE_SECRET_KEY. Cloud metadata endpoints (169.254.169.254, IMDSv6) are always blocked by the built-in SSRF guard.',
      },
      reference: {
        num: '08',
        id: 'reference',
        title: 'Environment Variables & REST API',
        lead: 'Click the copy icon inside any row to copy the variable assignment or endpoint path directly.',
        envTitle: 'ENVIRONMENT VARIABLES',
        envRows: [
          [
            'ISOPULSE_DB_FILE=/app/data/isopulse.db',
            'SQLite WAL database path for your real instance.',
          ],
          [
            'ISOPULSE_PUBLIC_DEMO_DB_FILE=/app/data/isopulse-demo.db',
            'Isolated SQLite database used when public demo mode is enabled.',
          ],
          [
            'ISOPULSE_PUBLIC_LANDING=false',
            'Serve the public landing page on / (app launcher moves to /workspace).',
          ],
          [
            'ISOPULSE_SITE_URL=https://isopulse.example.com',
            'Canonical public URL used for SEO, hreflang tags, and sitemap.xml.',
          ],
          ['ISOPULSE_AUTH_ENABLED=true', 'Enable scrypt RBAC login sessions and Audit Log.'],
          [
            'ISOPULSE_PUBLIC_READ=false',
            'Allow anonymous read-only access (uses the demo DB when public landing is enabled).',
          ],
          [
            'ISOPULSE_ADMIN_USER=admin',
            'Username for the bootstrap admin created on first empty boot.',
          ],
          [
            'ISOPULSE_ADMIN_PASSWORD=change-me-in-prod',
            'Initial password for the bootstrap admin account.',
          ],
          [
            'ISOPULSE_SECRET_KEY=replace-with-32-plus-char-random-key',
            '32+ character key used to encrypt provider tokens with AES-256-GCM.',
          ],
          [
            'ISOPULSE_ALLOW_PRIVATE_PROBES=true',
            'Allow polling private RFC1918 LAN targets while always blocking cloud metadata IPs.',
          ],
          [
            'ISOPULSE_MCP_ENABLED=false',
            'Expose the opt-in Model Context Protocol server at /api/mcp (disabled by default).',
          ],
          [
            'ISOPULSE_MCP_TOKEN=',
            'Optional static ADMIN-scope Bearer token for headless MCP clients; managed ACCESS tokens are recommended.',
          ],
        ],
        apiTitle: 'REST ENDPOINTS',
        apiRows: [
          ['GET /api/metrics', 'Docker HEALTHCHECK and live/demo telemetry batch.'],
          ['GET / PUT /api/cms', 'Read or save full topology, categories, projects, and runbooks.'],
          ['PATCH /api/cms/positions', 'Live 3D drag-layout coordinate updates.'],
          [
            'GET / POST /api/sources',
            'List or create telemetry providers (mutations are admin-only).',
          ],
          ['POST /api/sources/:id/test', 'Live provider connectivity test with SSRF protection.'],
          [
            'GET /api/sources/:id/discover',
            'Discover bindable targets, such as Zabbix hosts, for a provider.',
          ],
          ['GET /api/auth/me', 'Active session state, RBAC permissions, and datasetMode.'],
          [
            'POST /api/mcp',
            'Opt-in MCP endpoint (JSON-RPC over HTTP) authenticated with scoped Bearer tokens.',
          ],
          [
            'GET / POST /api/tokens',
            'List or create scoped MCP tokens from /cms -> ACCESS (admin-only).',
          ],
        ],
      },
      mcp: {
        num: '09',
        id: 'mcp',
        title: 'Connecting AI Agents via MCP (/api/mcp)',
        lead: 'isoPulse ships an opt-in Model Context Protocol server so Antigravity, Claude Code, Cursor, and any MCP-compatible agent can read your topology, query live telemetry, and edit infrastructure maps with scoped Bearer tokens.',
        enableTitle: 'OPT-IN & SCOPED TOKENS',
        enableSteps: [
          'Start isoPulse with ISOPULSE_MCP_ENABLED=true (disabled by default). Optionally set ISOPULSE_MCP_TOKEN to a static Bearer token for headless agents; leave it empty to rely only on managed tokens.',
          'Sign in as admin, open /cms -> ACCESS, and create a Bearer token with the minimum scope the agent needs: READ, WRITE, or ADMIN. The isp_live_... value is shown once — store it in your MCP client secret store.',
          'Point the client at https://your-domain/api/mcp with the Authorization: Bearer isp_live_... header. Tokens can be revoked from ACCESS at any time without restarting the container.',
        ],
        scopesTitle: 'TOKEN SCOPES & KEY TOOLS',
        toolsLabel: 'KEY TOOLS',
        resourcesLabel: 'RESOURCES',
        scopes: [
          {
            name: 'READ',
            summary:
              'Read-only inspection of topology, live telemetry, runbooks, and telemetry providers.',
            tools: ['get_topology', 'get_live_metrics', 'search_docs', 'list_sources'],
            resources: ['isopulse://topology', 'isopulse://metrics', 'isopulse://docs'],
          },
          {
            name: 'WRITE',
            summary:
              'Topology and documentation edits, including the CAD auto-layout pass on every node write.',
            tools: [
              'upsert_zone',
              'upsert_node',
              'delete_node',
              'connect_nodes',
              'upsert_project',
              'upsert_runbook',
              'bind_node_telemetry',
            ],
            resources: [],
          },
          {
            name: 'ADMIN',
            summary:
              'Provider diagnostics only. ADMIN does not grant user or token management over MCP.',
            tools: ['test_source'],
            resources: [],
          },
        ],
        layoutTitle: 'AUTO-LAYOUT CAD & NON-OVERLAPPING NODES',
        layoutBody:
          'Every MCP write that creates or moves a node runs through the same CAD layout pass as the 2D editor: nodes snap to the 0.5-unit grid and are pushed clear of existing nodes and zone borders, so agent-generated topologies never overlap. Links route as orthogonal PCB bus trunks automatically, and every coordinate remains editable later in /cms or with 3D DRAG LAYOUT.',
        auditTitle: 'AUDIT LOG TRACING',
        auditBody:
          'Each MCP mutation is recorded in the Audit Log with the actor mcp:<tokenName> (for example mcp:cursor-laptop). Filter /cms -> ACCESS -> AUDIT LOG by that prefix to see which agent changed what, when, and which tool it invoked.',
        clientTitle: 'CLIENT CONFIG — ANTIGRAVITY / CLAUDE CODE / CURSOR',
        clientLabel: 'COPYABLE JSON — mcpServers',
        clientNote:
          'Replace isopulse.example.com with your ISOPULSE_SITE_URL and paste the isp_live_... token generated in ACCESS.',
        tip: 'Keep ISOPULSE_MCP_ENABLED=false unless you actively use an agent. Issue one token per agent and per scope, and revoke tokens you no longer need.',
      },
    },
  },
  {
    metaTitle: 'Guía de isoPulse — Setup, Manual de Uso y Proveedores de Telemetría',
    metaDescription:
      'Guía completa de isoPulse: instalación en modo personal o multi-usuario, editor CAD 2D, visor 3D, runbooks Markdown, proveedores de telemetría real y variables de entorno.',
    navGuide: 'GUÍA',
    kicker: 'ISOPULSE // MANUAL DE SETUP Y USO',
    title: 'Documentación y Guía de Despliegue',
    subtitle:
      'Dos guías de arranque separadas (solo tú o multi-usuario con admin), manual práctico de cada módulo y configuración detallada de proveedores de telemetría.',
    tocTitle: 'SECCIONES',
    ctaViewer: 'PROBAR DEMO 3D ->',
    ctaWorkspace: 'ESPACIO',
    copyLabel: 'Copiar al portapapeles',
    copiedLabel: 'Copiado',
    sections: {
      solo: {
        num: '01',
        id: 'solo',
        title: 'Inicio rápido: Modo Personal (Solo tú)',
        lead: 'Ideal cuando solo vas a entrar tú desde tu red local o un servidor privado. Desactiva el login y abre directamente en /workspace con edición completa.',
        steps: [
          'Guarda el docker-compose.yml de abajo en una carpeta vacía (o ejecuta el comando rápido de docker run).',
          'Levanta el contenedor: SQLite WAL se inicializa automáticamente dentro del volumen /app/data.',
          'Abre http://localhost:4321 y empieza a dibujar tu infraestructura al instante sin crear cuentas.',
        ],
        composeTitle: 'docker-compose.yml — Modo Personal',
        dockerRunLabel: 'COMANDO RÁPIDO (DOCKER RUN)',
        tip: 'Mantén este modo accesible solo en localhost o en tu red privada. Si vas a compartir la instancia con un equipo o exponerla a Internet, usa la Sección 02 (Multi-usuario y Admin).',
      },
      team: {
        num: '02',
        id: 'team',
        title: 'Despliegue Multi-usuario y Admin (RBAC)',
        lead: 'Activa sesiones cifradas con scrypt, control de acceso por roles (ADMIN, EDITOR, VIEWER) y registro de auditoría para equipos o instancias públicas.',
        steps: [
          'Genera una clave aleatoria de 32+ caracteres para ISOPULSE_SECRET_KEY si vas a cifrar tokens de proveedores con AES-256-GCM.',
          'Configura ISOPULSE_AUTH_ENABLED=true, ISOPULSE_PUBLIC_READ=false (instancia privada) y una ISOPULSE_ADMIN_PASSWORD segura para el primer arranque.',
          'Inicia sesión en /es/login como admin y entra en /cms -> ACCESO para crear más cuentas ADMIN, EDITOR o VIEWER.',
        ],
        secretGenLabel: 'GENERAR CLAVE SECRETA DE 32 BYTES',
        composeTitle: 'docker-compose.yml — Multi-usuario y Admin',
        rolesTitle: 'PERMISOS RBAC',
        roles: [
          [
            'ADMIN',
            'Edición completa de topología, gestión de usuarios (ACCESO), proveedores de telemetría (FUENTES), importar/exportar JSON y Audit Log.',
          ],
          [
            'EDITOR',
            'Edita topología 2D, proyectos, categorías, runbooks Markdown y arrastre en vivo en 3D.',
          ],
          ['VIEWER', 'Acceso de solo lectura a tu instancia real en Visor 3D y Docs.'],
        ],
        publicDemoNote:
          'Modo Demo Pública opcional: activa ISOPULSE_PUBLIC_LANDING=true e ISOPULSE_PUBLIC_READ=true para mostrar la landing y una base de datos demo aislada a visitantes anónimos mientras los usuarios autenticados ven tu instancia real. En Docker Swarm, mantén siempre replicas: 1 con /app/data fijado a un volumen persistente.',
      },
      editor: {
        num: '03',
        id: 'editor',
        title: 'Diseñar tu topología en el Editor 2D (/cms)',
        lead: 'Construye y mantiene tu mapa de infraestructura visualmente en TOPOLOGÍA 2D sin editar JSON a mano.',
        steps: [
          {
            title: '1. Crear Zonas y Nodos',
            body: 'Añade zonas redimensionables (+ ZONA) para VPCs, clústeres o racks y coloca nodos (+ NODO) usando las 8 siluetas CAD: Internet, CDN/WAF, Load Balancer, Frontend, App Server, Database, Cache y Blob Storage.',
          },
          {
            title: '2. Selección múltiple, Copiar/Pegar y Herencia',
            body: 'Arrastra una caja o usa Cmd/Ctrl+clic para seleccionar varios nodos, moverlos en bloque, cambiar colores o copiar/pegar. Los nodos colocados dentro de una zona heredan su color de acento y categorías.',
          },
          {
            title: '3. Conectar enlaces con enrutado de bus PCB',
            body: 'Activa el modo CONECTAR, pulsa el nodo origen y el destino. Los troncos ortogonales compartidos estilo PCB mantienen limpios incluso diagramas densos.',
          },
          {
            title: '4. Guardar y respaldar (Import / Export JSON)',
            body: 'Pulsa GUARDAR en la barra superior para persistir en SQLite WAL. Desde la ruletita (⚙) -> DATOS // JSON puedes importar o exportar copias de seguridad (nunca se exportan secretos ni proveedores).',
          },
        ],
      },
      organization: {
        num: '04',
        id: 'organization',
        title: 'Proyectos y Categorización en 4 dimensiones',
        lead: 'Etiqueta tu infraestructura una sola vez para filtrar al instante tanto el Visor 3D como el Portal de Docs.',
        dimensions: [
          ['ENTORNO', 'Producción, Staging, Dev, DR — separa cargas vivas de entornos de prueba.'],
          [
            'PROVEEDOR',
            'Cloudflare, AWS, Azure, DigitalOcean, On-Prem — identifica dónde corre cada servicio.',
          ],
          [
            'SERVICIO',
            'CDN, API, Base de datos, Caché, Almacenamiento — filtra por capa arquitectónica.',
          ],
          ['GENERAL', 'SO, Docker, Kubernetes, Swarm, etiquetas técnicas personalizadas.'],
        ],
        projectTip:
          'Los proyectos en /cms -> PROYECTOS usan relaciones N:M: una misma base de datos o balanceador puede pertenecer a varios proyectos y aparecerá al filtrar cualquiera de ellos.',
      },
      viewer: {
        num: '05',
        id: 'viewer',
        title: 'Operar el Visor Isométrico 3D (/viewer)',
        lead: 'Explora la arquitectura en vivo, aísla incidencias y ajusta posiciones directamente en 3D.',
        items: [
          {
            title: 'Cámara y Ajustar Vista',
            body: 'Arrastra para moverte, rueda para hacer zoom, haz clic en cualquier nodo o enlace para abrir el inspector contextual y pulsa AJUSTAR VISTA (abajo a la izquierda) para encuadrar todo.',
          },
          {
            title: 'Filtros y Capas de Enlace',
            body: 'Abre FILTROS para filtrar por Proyecto, cualquiera de las 4 dimensiones de categoría o activar/ocultar capas (TRÁFICO, BASE DE DATOS, ALMACENAMIENTO). Las zonas grandes se contraen visualmente alrededor de los nodos filtrados.',
          },
          {
            title: 'Arrastre en vivo en 3D',
            body: 'Admins y editores pueden activar ARRASTRAR para recolocar nodos o zonas enteras en 3D con ajuste a rejilla (0.5) y guardado automático.',
          },
          {
            title: 'EN VIVO vs SIMULAR y Badges honestos',
            body: 'En demo pública arranca en SIMULAR (con simulador de incidencias 5xx). En tu instancia real autenticada arranca en EN VIVO etiquetando cada métrica con transparencia: MEDIDO, DERIVADO, LATIDO, SIMULADO o DESACTUALIZADO (>90s).',
          },
        ],
      },
      docs: {
        num: '06',
        id: 'docs',
        title: 'Documentación viva y Runbooks (/docs)',
        lead: 'Mantén el conocimiento operativo pegado a los servidores y proyectos exactos que describe.',
        points: [
          'Navega por Proyecto, Runbook/Página o Nodo individual con búsqueda instantánea desde la barra superior.',
          'Cada selección actualiza automáticamente el mini-visor 3D integrado enfocando solo los nodos relacionados — pulsa ABRIR EN 3D -> para saltar al visor completo.',
          'Admins y editores pueden crear (+ NUEVO RUNBOOK) y editar runbooks Markdown en /docs; visitantes anónimos y viewers tienen un portal limpio de solo lectura.',
        ],
      },
      providers: {
        num: '07',
        id: 'providers',
        title: 'Proveedores de Telemetría Real (/cms -> FUENTES)',
        lead: 'Sustituye los números simulados por métricas reales de tu infraestructura. isoPulse consulta los proveedores desde el servidor, cachea las respuestas y alimenta el estado en vivo del Visor 3D.',
        workflowTitle: 'CÓMO CONECTAR UN PROVEEDOR (4 PASOS)',
        workflow: [
          'Abre /cms -> FUENTES (solo admin) y crea un proveedor eligiendo Active Probe, Glances, Portainer, Cloudflare o Zabbix.',
          'Pulsa PROBAR para verificar conectividad de red, autenticación y targets detectados.',
          'Ve a TOPOLOGÍA 2D, selecciona un nodo, despliega su panel TELEMETRÍA y vincúlalo a la fuente + target.',
          'Pulsa GUARDAR, abre /viewer y comprueba que el nodo pasa a EN VIVO con badge MEDIDO.',
        ],
        items: [
          {
            badge: 'SIN AGENTE // HTTP · TCP · TLS',
            title: 'Active Probe',
            summary:
              'Comprobaciones de salud sin instalar nada en el servidor destino. Ideal para webs, reverse proxies, APIs y puertos TCP (bases de datos, colas, SSH).',
            fields: [
              ['URL base / Target', 'https://api.example.com/health  o  tcp://10.0.0.15:5432'],
              [
                'Credenciales',
                'Opcionales: token Bearer o Basic Auth si el endpoint está protegido.',
              ],
              [
                'Métricas obtenidas',
                'Estado up/down, código HTTP, latencia real (ms) y días restantes de certificado TLS.',
              ],
            ],
            snippetLabel: 'EJEMPLO DE TARGET',
            snippet: 'https://api.example.com/health',
          },
          {
            badge: 'HOST Y CONTENEDORES // API V4 Y V3',
            title: 'Glances',
            summary:
              'Monitor ligero de host con API REST. isoPulse autodetecta Glances /api/4 y /api/3 para leer la carga real del servidor y contenedores Docker individuales.',
            fields: [
              ['URL base', 'http://10.0.0.20:61208  (o https://glances.internal)'],
              [
                'Credenciales',
                'Opcionales: Basic Auth (usuario:contraseña) si ejecutas Glances con --password.',
              ],
              [
                'Métricas obtenidas',
                'CPU %, RAM %, uso de disco, tráfico de red I/O y salud por contenedor.',
              ],
            ],
            snippetLabel: 'ARRANCAR AGENTE GLANCES CON DOCKER',
            snippet:
              'docker run -d --name glances --restart unless-stopped -p 61208:61208 -e GLANCES_OPT="-w" --pid host -v /var/run/docker.sock:/var/run/docker.sock:ro nicolargo/glances:latest',
          },
          {
            badge: 'DOCKER Y SWARM // X-API-KEY',
            title: 'Portainer',
            summary:
              'Conecta con tu servidor Portainer mediante un token API de solo lectura para monitorizar réplicas de servicios Swarm y contenedores sin exponer el socket Docker a isoPulse.',
            fields: [
              [
                'URL base',
                'https://portainer.internal:9443  (isoPulse consulta /api/endpoints automáticamente)',
              ],
              [
                'Credenciales',
                'Access Token de Portainer enviado en X-API-Key (guárdalo como ${PORTAINER_API_KEY} o cifrado en el vault).',
              ],
              [
                'Métricas obtenidas',
                'Réplicas de servicios Swarm (2/2 sano, 1/2 degradado, 0/2 caído) y estado de contenedores.',
              ],
            ],
            snippetLabel: 'PASAR TOKEN POR REFERENCIA ENV (CERO SECRETOS EN SQLITE)',
            snippet: '${PORTAINER_API_KEY}',
          },
          {
            badge: 'TRÁFICO DE BORDE // GRAPHQL + LB',
            title: 'Cloudflare',
            summary:
              'Lee analíticas agregadas de borde desde la API GraphQL de Cloudflare para reflejar el tráfico CDN, WAF y del balanceador en tu topología sin almacenar logs individuales, IPs ni PII.',
            fields: [
              [
                'URL base',
                'https://api.cloudflare.com/client/v4  (los IDs de zona y cuenta permanecen en tu instancia)',
              ],
              [
                'Credenciales',
                'Token API de Cloudflare con Analytics:Read y, opcionalmente, Load Balancing:Read (guárdalo como ${CLOUDFLARE_API_TOKEN}).',
              ],
              [
                'Métricas obtenidas',
                'RPS agregados de borde, % Cache HIT, tasas 4xx/5xx y salud opcional de pools del balanceador.',
              ],
              [
                'Propagación por grafo',
                'El tráfico avanza automáticamente como métricas DERIVED hacia todos los nodos descendientes.',
              ],
            ],
            snippetLabel: 'PASAR TOKEN POR REFERENCIA ENV (CERO SECRETOS EN SQLITE)',
            snippet: '${CLOUDFLARE_API_TOKEN}',
          },
          {
            badge: 'SERVIDORES Y TRIGGERS // JSON-RPC 6.x Y 7.x',
            title: 'Zabbix',
            summary:
              'Consulta la API JSON-RPC de Zabbix, autodetectando el token Bearer de Zabbix 7 frente a la autenticación de Zabbix 6, y refleja métricas de host y triggers activos directamente en tus nodos 3D.',
            fields: [
              ['URL base', 'https://zabbix.internal  (endpoint JSON-RPC en /api_jsonrpc.php)'],
              [
                'Credenciales',
                'Token API de Zabbix enviado como cabecera Bearer en 7.x o mediante el campo auth clásico en 6.x (guárdalo como ${ZABBIX_API_TOKEN}).',
              ],
              [
                'Descubrimiento de hosts',
                'Pulsa DESCUBRIR en el editor 2D para listar los hosts de Zabbix y vincular uno sin escribir IDs.',
              ],
              [
                'Métricas obtenidas',
                'CPU %, RAM % y tráfico de red por host, además del estado de triggers High/Disaster.',
              ],
            ],
            snippetLabel: 'PASAR TOKEN POR REFERENCIA ENV (CERO SECRETOS EN SQLITE)',
            snippet: '${ZABBIX_API_TOKEN}',
          },
        ],
        vaultTitle: 'VAULT DE SECRETOS Y PROTECCIÓN ANTI-SSRF',
        vaultBody:
          'Puedes guardar credenciales de dos formas seguras: (1) escribe ${NOMBRE_VAR_ENV} en el campo del token para que isoPulse lo lea de las variables de entorno del contenedor sin guardar ningún secreto en SQLite, o (2) pega el token directamente para que isoPulse lo cifre en reposo con AES-256-GCM usando ISOPULSE_SECRET_KEY. Las IPs de metadata cloud (169.254.169.254, IMDSv6) se bloquean siempre automáticamente.',
      },
      reference: {
        num: '08',
        id: 'reference',
        title: 'Variables de Entorno y API REST',
        lead: 'Pulsa el icono de copiar a la derecha de cualquier fila para copiar la variable o ruta directamente.',
        envTitle: 'VARIABLES DE ENTORNO',
        envRows: [
          [
            'ISOPULSE_DB_FILE=/app/data/isopulse.db',
            'Ruta de la base de datos SQLite WAL de tu instancia real.',
          ],
          [
            'ISOPULSE_PUBLIC_DEMO_DB_FILE=/app/data/isopulse-demo.db',
            'Base de datos SQLite aislada usada cuando el modo demo pública está activo.',
          ],
          [
            'ISOPULSE_PUBLIC_LANDING=false',
            'Sirve la landing pública en / (el launcher pasa a /workspace).',
          ],
          [
            'ISOPULSE_SITE_URL=https://isopulse.example.com',
            'URL canónica pública para SEO, etiquetas hreflang y sitemap.xml.',
          ],
          ['ISOPULSE_AUTH_ENABLED=true', 'Activa sesiones de login RBAC con scrypt y Audit Log.'],
          [
            'ISOPULSE_PUBLIC_READ=false',
            'Permite lectura anónima (usa la DB demo cuando la landing pública está activa).',
          ],
          [
            'ISOPULSE_ADMIN_USER=admin',
            'Usuario del administrador inicial creado en el primer arranque vacío.',
          ],
          [
            'ISOPULSE_ADMIN_PASSWORD=change-me-in-prod',
            'Contraseña inicial para la cuenta de administrador.',
          ],
          [
            'ISOPULSE_SECRET_KEY=replace-with-32-plus-char-random-key',
            'Clave de 32+ caracteres para cifrar tokens de proveedores con AES-256-GCM.',
          ],
          [
            'ISOPULSE_ALLOW_PRIVATE_PROBES=true',
            'Permite sondear targets en redes privadas RFC1918 bloqueando siempre IPs de metadata cloud.',
          ],
          [
            'ISOPULSE_MCP_ENABLED=false',
            'Expone el servidor Model Context Protocol opcional en /api/mcp (desactivado por defecto).',
          ],
          [
            'ISOPULSE_MCP_TOKEN=',
            'Token Bearer estático opcional con alcance ADMIN para clientes MCP headless; se recomiendan los tokens gestionados en ACCESO.',
          ],
        ],
        apiTitle: 'ENDPOINTS REST',
        apiRows: [
          ['GET /api/metrics', 'HEALTHCHECK de Docker y lote de telemetría live/demo.'],
          [
            'GET / PUT /api/cms',
            'Lectura y guardado completo de topología, categorías, proyectos y runbooks.',
          ],
          ['PATCH /api/cms/positions', 'Actualización de coordenadas al arrastrar en 3D.'],
          [
            'GET / POST /api/sources',
            'Listado y alta de proveedores de telemetría (mutaciones solo admin).',
          ],
          ['POST /api/sources/:id/test', 'Prueba de conectividad en vivo con protección SSRF.'],
          [
            'GET /api/sources/:id/discover',
            'Descubre targets vinculables, como hosts de Zabbix, para un proveedor.',
          ],
          ['GET /api/auth/me', 'Estado de sesión, permisos RBAC y datasetMode activo.'],
          [
            'POST /api/mcp',
            'Endpoint MCP opcional (JSON-RPC sobre HTTP) autenticado con tokens Bearer de alcance limitado.',
          ],
          [
            'GET / POST /api/tokens',
            'Lista o crea tokens MCP con alcance desde /cms -> ACCESO (solo admin).',
          ],
        ],
      },
      mcp: {
        num: '09',
        id: 'mcp',
        title: 'Conectar Agentes IA vía MCP (/api/mcp)',
        lead: 'isoPulse incluye un servidor Model Context Protocol opcional para que Antigravity, Claude Code, Cursor y cualquier agente compatible MCP lean tu topología, consulten telemetría en vivo y editen mapas de infraestructura con tokens Bearer de alcance limitado.',
        enableTitle: 'ACTIVACIÓN Y TOKENS CON ALCANCE',
        enableSteps: [
          'Arranca isoPulse con ISOPULSE_MCP_ENABLED=true (desactivado por defecto). Opcionalmente define ISOPULSE_MCP_TOKEN con un token Bearer estático para agentes headless; déjalo vacío si prefieres gestionar todos los tokens desde la interfaz.',
          'Inicia sesión como admin, abre /cms -> ACCESO y crea un token Bearer con el alcance mínimo que necesite el agente: READ, WRITE o ADMIN. El valor isp_live_... se muestra una sola vez; guárdalo en el gestor de secretos de tu cliente MCP.',
          'Configura el cliente contra https://tu-dominio/api/mcp con la cabecera Authorization: Bearer isp_live_.... Puedes revocar tokens desde ACCESO en cualquier momento sin reiniciar el contenedor.',
        ],
        scopesTitle: 'ALCANCES DE TOKEN Y HERRAMIENTAS CLAVE',
        toolsLabel: 'HERRAMIENTAS CLAVE',
        resourcesLabel: 'RECURSOS',
        scopes: [
          {
            name: 'READ',
            summary:
              'Inspección de solo lectura de topología, telemetría en vivo, runbooks y proveedores de telemetría.',
            tools: ['get_topology', 'get_live_metrics', 'search_docs', 'list_sources'],
            resources: ['isopulse://topology', 'isopulse://metrics', 'isopulse://docs'],
          },
          {
            name: 'WRITE',
            summary:
              'Edición de topología y documentación, incluido el auto-layout CAD en cada escritura de nodo.',
            tools: [
              'upsert_zone',
              'upsert_node',
              'delete_node',
              'connect_nodes',
              'upsert_project',
              'upsert_runbook',
              'bind_node_telemetry',
            ],
            resources: [],
          },
          {
            name: 'ADMIN',
            summary:
              'Solo diagnóstico de proveedores. ADMIN no concede gestión de usuarios ni de tokens por MCP.',
            tools: ['test_source'],
            resources: [],
          },
        ],
        layoutTitle: 'AUTO-LAYOUT CAD Y NODOS SIN SOLAPES',
        layoutBody:
          'Cada escritura MCP que crea o mueve un nodo pasa por el mismo motor de auto-layout CAD que el editor 2D: los nodos se ajustan a la rejilla de 0.5 unidades y se separan de los nodos y bordes de zona existentes, de modo que las topologías generadas por agentes nunca se solapan. Los enlaces se enrutan automáticamente como troncos ortogonales PCB y cada coordenada sigue siendo editable después en /cms o con ARRASTRAR en 3D.',
        auditTitle: 'TRAZABILIDAD EN EL AUDIT LOG',
        auditBody:
          'Cada mutación MCP se registra en el Audit Log con el actor mcp:<nombreToken> (por ejemplo mcp:cursor-laptop). Filtra en /cms -> ACCESO -> AUDIT LOG por ese prefijo para ver qué agente cambió qué, cuándo y qué herramienta invocó.',
        clientTitle: 'CONFIGURACIÓN DE CLIENTE — ANTIGRAVITY / CLAUDE CODE / CURSOR',
        clientLabel: 'JSON COPIABLE — mcpServers',
        clientNote:
          'Sustituye isopulse.example.com por tu ISOPULSE_SITE_URL y pega el token isp_live_... generado en ACCESO.',
        tip: 'Mantén ISOPULSE_MCP_ENABLED=false si no usas agentes de forma activa. Emite un token por agente y alcance, y revoca los que ya no necesites.',
      },
    },
  },
);
