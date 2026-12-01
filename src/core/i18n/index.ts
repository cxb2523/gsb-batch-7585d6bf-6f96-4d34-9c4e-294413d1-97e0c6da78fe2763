export type Locale = 'en' | 'es';

export const SUPPORTED_LOCALES = ['en', 'es'] as const;

export const LANG_COOKIE = 'isopulse-lang';

export const DEFAULT_LOCALE: Locale = 'en';

export const LOCALE_OPTIONS: ReadonlyArray<{
  code: Locale;
  short: string;
  nativeName: string;
}> = [
  { code: 'es', short: 'ES', nativeName: 'Español' },
  { code: 'en', short: 'EN', nativeName: 'English' },
];

const LOCALE_PREFIX = /^\/(en|es)(?=\/|$)/;

export function isLocale(value: string): value is Locale {
  return (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

function normalizePath(path: string): string {
  if (!path) return '/';
  return path.startsWith('/') ? path : `/${path}`;
}

export function extractLocaleFromPath(pathname: string): {
  locale: Locale | null;
  strippedPath: string;
} {
  const normalized = normalizePath(pathname);
  const match = LOCALE_PREFIX.exec(normalized);
  if (!match) return { locale: null, strippedPath: normalized };

  const rawLocale = match[1];
  if (!isLocale(rawLocale)) return { locale: null, strippedPath: normalized };

  const locale = rawLocale;
  const rest = normalized.slice(match[0].length);
  return { locale, strippedPath: rest.length > 0 ? rest : '/' };
}

export function detectLocaleFromRequest(request: Request): Locale {
  const cookie = request.headers.get('cookie');
  if (cookie) {
    const match = new RegExp(`(?:^|;\\s*)${LANG_COOKIE}=([^;]*)`).exec(cookie);
    if (match) {
      let value = match[1].trim();
      try {
        value = decodeURIComponent(value);
      } catch {
        // Keep the raw cookie value when it is not valid percent-encoding.
      }
      if (isLocale(value)) return value;
    }
  }

  const acceptLanguage = request.headers.get('accept-language') ?? '';
  const candidates = acceptLanguage
    .split(',')
    .map((part) => {
      const [tag, ...params] = part.trim().split(';');
      const qualityParam = params.find((param) => param.trim().startsWith('q='));
      const quality = qualityParam ? Number.parseFloat(qualityParam.trim().slice(2)) : 1;
      return {
        tag: tag.trim().toLowerCase(),
        quality: Number.isFinite(quality) ? quality : 0,
      };
    })
    .filter((entry) => entry.tag.length > 0 && entry.quality > 0)
    .toSorted((a, b) => b.quality - a.quality);

  for (const entry of candidates) {
    if (entry.tag === 'es' || entry.tag.startsWith('es-')) return 'es';
    if (entry.tag === 'en' || entry.tag.startsWith('en-')) return 'en';
  }

  return DEFAULT_LOCALE;
}

export function localizePath(path: string, locale: Locale): string {
  const { strippedPath } = extractLocaleFromPath(path);
  if (strippedPath === '/') return `/${locale}/`;
  return `/${locale}${strippedPath}`;
}

export function switchLocaleInPath(pathname: string, search: string, targetLocale: Locale): string {
  const { strippedPath } = extractLocaleFromPath(pathname);
  return `${localizePath(strippedPath, targetLocale)}${search}`;
}

export function getClientLocaleFromLocation(): Locale {
  if (typeof window !== 'undefined') {
    const fromPath = extractLocaleFromPath(window.location.pathname).locale;
    if (fromPath) return fromPath;
  }
  if (typeof document !== 'undefined') {
    const documentLang = document.documentElement.lang.toLowerCase();
    if (documentLang === 'es' || documentLang.startsWith('es-')) return 'es';
  }
  return DEFAULT_LOCALE;
}

function localizedCopy<T>(en: T, es: T): Record<Locale, T> {
  return { en, es };
}

const CODE_CLASS = 'font-mono-tech text-[12px] text-[var(--text-primary)]';

export const brandMarqueeItems: Record<Locale, readonly string[]> = {
  en: [
    'PURE THREE.JS PRECISION CAD',
    'PCB SHARED BUS ROUTING',
    'MULTI-SOURCE SSR TELEMETRY',
    '1-DRAW-CALL GPU PARTICLE FLOW',
    '2D CAD CMS + AUTO-FILTERED 3D DOCS',
    'SQLITE WAL + DRIZZLE ORM',
    'ZERO EXTERNAL REQUESTS · GDPR READY',
    'APACHE 2.0 · OPEN SOURCE BY Cuti27',
  ],
  es: [
    'CAD DE PRECISIÓN CON THREE.JS PURO',
    'ENRUTADO DE BUS COMPARTIDO PCB',
    'TELEMETRÍA SSR MULTIFUENTE',
    'FLUJO DE PARTÍCULAS GPU EN 1 LLAMADA',
    'CMS CAD 2D + DOCS 3D AUTOFILTRADOS',
    'SQLITE WAL + DRIZZLE ORM',
    'CERO PETICIONES EXTERNAS · LISTO PARA RGPD',
    'APACHE 2.0 · CÓDIGO ABIERTO POR Cuti27',
  ],
};

export const navbarCopy = localizedCopy(
  {
    homeAria: 'isoPulse home',
    modulesAria: 'Modules',
    languageAria: 'Language',
    overview: 'OVERVIEW',
    workspace: 'WORKSPACE',
    viewer: 'VIEWER',
    docs: 'DOCS',
    cms: 'EDITOR',
    demoDb: 'DEMO DB',
    signIn: 'SIGN IN',
    logout: 'LOGOUT',
    loggingOut: 'EXITING',
    editorLockedTitle: 'Sign in to edit the topology',
  },
  {
    homeAria: 'Inicio de isoPulse',
    modulesAria: 'Módulos',
    languageAria: 'Idioma',
    overview: 'INICIO',
    workspace: 'ESPACIO',
    viewer: 'VISOR 3D',
    docs: 'DOCS',
    cms: 'EDITOR',
    demoDb: 'DEMO DB',
    signIn: 'ENTRAR',
    logout: 'SALIR',
    loggingOut: 'SALIENDO',
    editorLockedTitle: 'Inicia sesión para editar la topología',
  },
);

export const loginCopy = localizedCopy(
  {
    metaTitle: 'isoPulse — Sign In',
    languageAria: 'Language',
    home: '<- HOME',
    authBadge: 'AUTH',
    kicker: 'ISOPULSE // AUTH',
    title: 'Sign in',
    subtitle: 'Operator credentials are required to access the workspace.',
    usernameLabel: 'Username',
    usernamePlaceholder: 'operator',
    passwordLabel: 'Password',
    passwordPlaceholder: 'required',
    submit: 'SIGN IN',
    submitting: 'AUTHENTICATING...',
    session: 'SESSION // HTTPONLY',
    ttl: 'TTL 7D',
    errors: {
      required: 'Username and password are required',
      invalid: 'Invalid username or password',
      generic: 'Unable to sign in',
      rate: 'Too many attempts. Retry in {sec}s.',
      network: 'Network error. Try again.',
    },
  },
  {
    metaTitle: 'isoPulse — Iniciar sesión',
    languageAria: 'Idioma',
    home: '<- INICIO',
    authBadge: 'ACCESO',
    kicker: 'ISOPULSE // ACCESO',
    title: 'Iniciar sesión',
    subtitle: 'Se requieren credenciales de operador para acceder al espacio de trabajo.',
    usernameLabel: 'Usuario',
    usernamePlaceholder: 'operador',
    passwordLabel: 'Contraseña',
    passwordPlaceholder: 'obligatoria',
    submit: 'ENTRAR',
    submitting: 'AUTENTICANDO...',
    session: 'SESIÓN // HTTPONLY',
    ttl: 'TTL 7D',
    errors: {
      required: 'Usuario y contraseña son obligatorios',
      invalid: 'Usuario o contraseña incorrectos',
      generic: 'No se pudo iniciar sesión',
      rate: 'Demasiados intentos. Reintenta en {sec}s.',
      network: 'Error de red. Inténtalo de nuevo.',
    },
  },
);

export const notFoundCopy = localizedCopy(
  {
    metaTitle: '404 — Node Not Found | isoPulse',
    kicker: 'ERROR 404 // ROUTE UNREACHABLE',
    title: 'Node or route not found',
    body: 'The requested path does not exist in this topology or has been moved.',
    pathLabel: 'REQUESTED PATH',
    ctaHome: 'BACK TO HOME ->',
    ctaWorkspace: 'WORKSPACE',
    ctaViewer: '3D VIEWER',
    ctaDocs: 'DOCS',
    statusCode: 'STATUS 404 // DISCONNECTED',
  },
  {
    metaTitle: '404 — Ruta no encontrada | isoPulse',
    kicker: 'ERROR 404 // RUTA INALCANZABLE',
    title: 'Nodo o ruta no encontrados',
    body: 'La ruta solicitada no existe en esta topología o ha sido movida.',
    pathLabel: 'RUTA SOLICITADA',
    ctaHome: 'VOLVER AL INICIO ->',
    ctaWorkspace: 'ESPACIO',
    ctaViewer: 'VISOR 3D',
    ctaDocs: 'DOCS',
    statusCode: 'ESTADO 404 // DESCONECTADO',
  },
);

export const workspaceCopy = localizedCopy(
  {
    metaTitle: 'isoPulse — Workspace',
    metaDescription:
      'isoPulse workspace launcher: open the 3D isometric topology viewer, infrastructure documentation portal, or 2D CAD CMS editor.',
    languageAria: 'Language',
    homeAria: 'isoPulse home',
    modulesAria: 'Modules',
    nav: {
      workspace: 'WORKSPACE',
      viewer: 'VIEWER',
      docs: 'DOCS',
      editor: 'EDITOR',
      overview: 'OVERVIEW',
      signIn: 'SIGN IN',
      logout: 'LOGOUT',
      demoDb: 'DEMO DB',
    },
    hero: {
      kicker: 'WORKSPACE // SELECT MODULE',
      heading: 'Isometric observability, documentation and architecture design',
      subtitle:
        'Explore your infrastructure in 3D with live multi-source telemetry, browse runbooks and projects with their filtered map, or design new topologies from the 2D editor.',
    },
    units: {
      nodes: 'NODES',
      edges: 'EDGES',
      zones: 'ZONES',
      projects: 'PROJECTS',
      runbooks: 'RUNBOOKS',
      categories: 'CATEGORIES',
    },
    labels: {
      open: 'OPEN ->',
      loginRequired: 'LOGIN REQUIRED ->',
    },
    cards: {
      viewer: {
        kicker: '01 // 3D ENGINE',
        title: 'VIEWER',
        body: 'Real-time 3D isometric plane with multi-source metrics, project and environment filters, incident simulator, and live dragging.',
      },
      docs: {
        kicker: '02 // KNOWLEDGE',
        title: 'DOCS',
        body: 'Full-screen documentation portal for projects, nodes, and Markdown runbooks, with an automatically filtered 3D mini-viewer.',
      },
      editor: {
        kicker: '03 // CMS & CAD',
        title: 'EDITOR',
        body: '2D builder with multi-select, resizable groups, IPs, colors, N:M project catalog, categories, and JSON Import/Export.',
      },
    },
    footer: {
      left: 'ISOPULSE // PRECISION CAD TOPOLOGY',
      right: 'SQLITE + WAL PERSISTENCE',
    },
  },
  {
    metaTitle: 'isoPulse — Espacio de trabajo',
    metaDescription:
      'Lanzador del espacio de trabajo de isoPulse: abre el visor de topología isométrica 3D, el portal de documentación de infraestructura o el editor CMS CAD 2D.',
    languageAria: 'Idioma',
    homeAria: 'Inicio de isoPulse',
    modulesAria: 'Módulos',
    nav: {
      workspace: 'ESPACIO',
      viewer: 'VISOR 3D',
      docs: 'DOCS',
      editor: 'EDITOR',
      overview: 'INICIO',
      signIn: 'ENTRAR',
      logout: 'SALIR',
      demoDb: 'DEMO DB',
    },
    hero: {
      kicker: 'ESPACIO DE TRABAJO // SELECCIONAR MÓDULO',
      heading: 'Observabilidad isométrica, documentación y diseño de arquitectura',
      subtitle:
        'Explora tu infraestructura en 3D con telemetría multifuente en vivo, consulta runbooks y proyectos con su mapa filtrado o diseña nuevas topologías desde el editor 2D.',
    },
    units: {
      nodes: 'NODOS',
      edges: 'ENLACES',
      zones: 'ZONAS',
      projects: 'PROYECTOS',
      runbooks: 'RUNBOOKS',
      categories: 'CATEGORÍAS',
    },
    labels: {
      open: 'ABRIR ->',
      loginRequired: 'ACCESO REQUERIDO ->',
    },
    cards: {
      viewer: {
        kicker: '01 // MOTOR 3D',
        title: 'VISOR 3D',
        body: 'Plano isométrico 3D en tiempo real con métricas multifuente, filtros por proyecto o entorno, simulador de incidencias y arrastre en vivo.',
      },
      docs: {
        kicker: '02 // CONOCIMIENTO',
        title: 'DOCS',
        body: 'Portal de documentación a pantalla completa para proyectos, nodos y runbooks Markdown, con mini-visor 3D filtrado automáticamente.',
      },
      editor: {
        kicker: '03 // CMS Y CAD',
        title: 'EDITOR',
        body: 'Creador 2D con selección múltiple, grupos redimensionables, IPs, colores, catálogo de proyectos N:M, categorías e Import/Export JSON.',
      },
    },
    footer: {
      left: 'ISOPULSE // TOPOLOGÍA CAD DE PRECISIÓN',
      right: 'PERSISTENCIA SQLITE + WAL',
    },
  },
);

export const landingCopy = localizedCopy(
  {
    metaTitle: 'isoPulse — Self-Hosted 3D Network Topology, Telemetry & Docs',
    metaDescription:
      'Open-source 3D isometric network topology viewer with live telemetry (Cloudflare, Zabbix, Glances, Portainer, Probes), MCP server, 2D CAD editor & Markdown docs. One Docker container, Apache 2.0.',
    languageAria: 'Language',
    tagline: 'PRECISION CAD TOPOLOGY',
    nav: {
      overview: 'OVERVIEW',
      workspace: 'WORKSPACE',
      viewer: 'VIEWER',
      docs: 'DOCS',
      editor: 'EDITOR',
      capabilities: 'CAPABILITIES',
      selfHost: 'SELF-HOST',
      faq: 'FAQ',
      github: 'GITHUB',
    },
    hero: {
      badge: 'APACHE 2.0 · SELF-HOSTED · ZERO EXTERNAL REQUESTS',
      title: '3D isometric topology, live telemetry & runbooks.',
      subtitleLead: 'isoPulse',
      subtitleBody:
        'unifies a pure Three.js CAD map, multi-source telemetry, 2D editor, and Markdown docs in one container.',
      ctaViewer: 'OPEN LIVE 3D VIEWER ->',
      ctaWorkspace: 'LAUNCH WORKSPACE',
      ctaSource: 'SOURCE CODE',
      specs: [
        { value: '8 CAD', label: '3D SILHOUETTES' },
        { value: '1 DRAW', label: 'INSTANCED FLOW' },
        { value: 'SQLITE', label: 'WAL + DRIZZLE' },
        { value: '0 CDN', label: 'GDPR SELF-HOSTED' },
      ],
      engineLabel: 'ENGINE // HYPERFRAMES 3D PREVIEW',
      fpsLabel: '30 FPS · LOOP',
      liveDemo: 'LIVE DEMO',
      inspect: 'INSPECT 3D ->',
    },
    capabilities: {
      kicker: '01 // WHY ISOPULSE',
      heading: 'Living architecture. Zero SaaS lock-in.',
      items: [
        {
          kicker: '01 // THREE.JS CAD',
          title: '3D silhouettes & PCB bus routing',
          body: 'Eight infrastructure silhouettes, clean orthogonal bus routing, and smooth 60 FPS traffic flow.',
        },
        {
          kicker: '02 // LIVE TELEMETRY',
          title: 'Multi-source SSR aggregation',
          body: 'Connect Active Probe (HTTP/TCP/TLS), Glances, Portainer, Cloudflare, and Zabbix per node with automatic DERIVED flow propagation and server-side secrets.',
        },
        {
          kicker: '03 // 2D CMS & DOCS',
          title: 'Visual editor & filtered 3D runbooks',
          body: `Edit zones, N:M projects, and categories in 2D. Read Markdown runbooks in <code class="${CODE_CLASS}">/docs</code> with an auto-fitted 3D mini-map.`,
        },
        {
          kicker: '04 // SELF-HOSTED GDPR',
          title: 'One container, SQLite WAL & RBAC',
          body: `No external DB or CDNs. SQLite WAL + Drizzle ORM, optional <code class="${CODE_CLASS}">admin/editor/viewer</code> RBAC, Audit Log, and self-hosted fonts.`,
        },
      ],
    },
    modules: {
      kicker: '02 // MODULES',
      heading: 'Explore the live demo',
      openWorkspace: 'OPEN WORKSPACE ->',
      open: 'OPEN ->',
      items: [
        {
          path: '/viewer',
          title: '3D TOPOLOGY VIEWER',
          body: 'Live isometric map with link layer toggles, filters, incident simulator, and fit-to-view.',
        },
        {
          path: '/docs',
          title: 'INFRASTRUCTURE DOCS',
          body: 'Full-screen Markdown runbooks linked to projects and nodes with an auto-filtered 3D preview.',
        },
        {
          path: '/cms',
          title: '2D CAD EDITOR & CMS',
          body: 'Visual 2D builder with PCB buses, categories, projects, JSON Import/Export, and RBAC.',
        },
      ],
    },
    deploy: {
      kicker: '03 // SELF-HOST',
      heading: 'Deploy in 60 seconds',
      body: `Multi-arch <code class="${CODE_CLASS}">amd64</code> &amp; <code class="${CODE_CLASS}">arm64</code> image on GHCR. One container, one volume.`,
      bullets: [
        'HEALTHCHECK: GET /api/metrics',
        'SQLITE WAL: /app/data/isopulse.db',
        'PORTAINER & DOCKER COMPOSE READY',
      ],
      configFile: 'docker-compose.yml',
      imageRef: 'GHCR.IO/CUTI27/ISOPULSE',
    },
    faq: {
      kicker: '04 // FAQ',
      heading: 'How it works',
      items: [
        {
          q: 'What telemetry sources can I connect today?',
          a: 'Active Probe (HTTP/HTTPS, TCP, and TLS expiry with zero keys), Glances (CPU, RAM, disk, and containers), Portainer Swarm (service replicas), Cloudflare (GraphQL Analytics & LB with DERIVED edge flow), and Zabbix 6/7 (host discovery & triggers), all configured in /cms.',
        },
        {
          q: 'How do I design and organize my infrastructure?',
          a: 'Use the 2D CAD editor with multi-select, resizable zones, N:M projects, 4-dimension categories, and direct 3D drag layout with grid snap.',
        },
        {
          q: 'How does documentation connect to the 3D map?',
          a: 'Every project, node, and Markdown runbook in /docs embeds a 3D mini-viewer that automatically filters and fits to the affected services.',
        },
        {
          q: 'Can I showcase a public demo without exposing my network?',
          a: 'Yes. Public visitors see an isolated demo database with simulated traffic; signing in switches seamlessly to your real topology and live metrics.',
        },
      ],
    },
    openSource: {
      kicker: 'OPEN SOURCE // APACHE 2.0',
      heading: 'Free to self-host, built in the open by Cuti27',
      body: `Free for homelabs and commercial teams keeping <code class="${CODE_CLASS}">LICENSE</code> and <code class="${CODE_CLASS}">NOTICE</code> attribution.`,
      sponsor: 'SPONSOR ON GITHUB ->',
      star: 'STAR REPO',
    },
    finalCta: {
      kicker: 'READY TO MAP YOUR INFRASTRUCTURE?',
      heading: 'Launch the live 3D viewer in one click.',
      body: 'Explore the interactive demo topology right now or spin up your own container in 60 seconds.',
      primary: 'OPEN 3D VIEWER ->',
      secondary: 'LAUNCH WORKSPACE',
      deploy: 'DOCKER QUICKSTART',
    },
    footer: {
      copyright: 'ISOPULSE // APACHE 2.0 · © 2026 Cuti27',
      workspace: 'WORKSPACE',
      viewer: 'VIEWER',
      docs: 'DOCS',
      llms: 'LLMS.TXT',
      sitemap: 'SITEMAP',
      github: 'GITHUB',
    },
    units: {
      nodes: 'NODES',
      edges: 'EDGES',
      projects: 'PROJECTS',
      runbooks: 'RUNBOOKS',
      zones: 'ZONES',
      categories: 'CATEGORIES',
      sqliteWal: 'SQLITE WAL',
    },
  },
  {
    metaTitle: 'isoPulse — Topología 3D, Telemetría y Docs Autoalojados',
    metaDescription:
      'Visor 3D isométrico open-source con telemetría real (Cloudflare, Zabbix, Glances, Portainer, Probes), servidor MCP, editor CAD 2D y runbooks Markdown. Un contenedor Docker, SQLite WAL, Apache 2.0.',
    languageAria: 'Idioma',
    tagline: 'TOPOLOGÍA CAD DE PRECISIÓN',
    nav: {
      overview: 'INICIO',
      workspace: 'ESPACIO',
      viewer: 'VISOR 3D',
      docs: 'DOCS',
      editor: 'EDITOR',
      capabilities: 'CAPACIDADES',
      selfHost: 'AUTOALOJAR',
      faq: 'PREGUNTAS',
      github: 'GITHUB',
    },
    hero: {
      badge: 'APACHE 2.0 · AUTOALOJADO · 0 PETICIONES EXTERNAS',
      title: 'Topología 3D isométrica, telemetría en vivo y runbooks.',
      subtitleLead: 'isoPulse',
      subtitleBody:
        'unifica mapa CAD en Three.js puro, telemetría real, editor 2D y docs Markdown en un solo contenedor.',
      ctaViewer: 'ABRIR VISOR 3D EN VIVO ->',
      ctaWorkspace: 'ABRIR ESPACIO',
      ctaSource: 'CÓDIGO FUENTE',
      specs: [
        { value: '8 CAD', label: 'SILUETAS 3D' },
        { value: '1 DRAW', label: 'FLUJO INSTANCIADO' },
        { value: 'SQLITE', label: 'WAL + DRIZZLE' },
        { value: '0 CDN', label: 'RGPD AUTOALOJADO' },
      ],
      engineLabel: 'MOTOR // PREVISUALIZACIÓN 3D HYPERFRAMES',
      fpsLabel: '30 FPS · BUCLE',
      liveDemo: 'DEMO EN VIVO',
      inspect: 'INSPECCIONAR 3D ->',
    },
    capabilities: {
      kicker: '01 // POR QUÉ ISOPULSE',
      heading: 'Arquitectura viva. Cero dependencia SaaS.',
      items: [
        {
          kicker: '01 // THREE.JS CAD',
          title: 'Siluetas 3D y bus PCB',
          body: 'Ocho siluetas de infraestructura, trazado ortogonal limpio y flujo animado en tiempo real a 60 FPS.',
        },
        {
          kicker: '02 // TELEMETRÍA REAL',
          title: 'Agregación multifuente en SSR',
          body: 'Conecta Active Probe (HTTP/TCP/TLS), Glances, Portainer, Cloudflare y Zabbix por nodo con propagación automática de flujo DERIVED y claves en servidor.',
        },
        {
          kicker: '03 // CMS 2D Y DOCS',
          title: 'Editor visual y runbooks con 3D',
          body: `Edita zonas, proyectos N:M y categorías en 2D. Consulta runbooks en <code class="${CODE_CLASS}">/docs</code> con mini-visor 3D autofiltrado.`,
        },
        {
          kicker: '04 // AUTOALOJADO RGPD',
          title: 'Un contenedor, SQLite WAL y RBAC',
          body: `Sin BD externa ni CDNs. SQLite WAL + Drizzle ORM, RBAC opcional <code class="${CODE_CLASS}">admin/editor/viewer</code>, auditoría y fuentes locales.`,
        },
      ],
    },
    modules: {
      kicker: '02 // MÓDULOS',
      heading: 'Explora la demo en vivo',
      openWorkspace: 'ABRIR ESPACIO ->',
      open: 'ABRIR ->',
      items: [
        {
          path: '/viewer',
          title: 'VISOR 3D',
          body: 'Mapa isométrico con capas de enlace, filtros, simulador de incidencias y ajuste automático.',
        },
        {
          path: '/docs',
          title: 'DOCUMENTACIÓN',
          body: 'Runbooks Markdown a pantalla completa con mini-visor 3D filtrado por proyecto o nodo.',
        },
        {
          path: '/cms',
          title: 'EDITOR CAD 2D',
          body: 'Constructor 2D con buses PCB, categorías, proyectos, Import/Export JSON y RBAC.',
        },
      ],
    },
    deploy: {
      kicker: '03 // AUTOALOJAR',
      heading: 'Despliega en 60 segundos',
      body: `Imagen multi-arquitectura <code class="${CODE_CLASS}">amd64</code> y <code class="${CODE_CLASS}">arm64</code> en GHCR. Un contenedor, un volumen.`,
      bullets: [
        'HEALTHCHECK: GET /api/metrics',
        'SQLITE WAL: /app/data/isopulse.db',
        'LISTO PARA PORTAINER Y DOCKER COMPOSE',
      ],
      configFile: 'docker-compose.yml',
      imageRef: 'GHCR.IO/CUTI27/ISOPULSE',
    },
    faq: {
      kicker: '04 // PREGUNTAS',
      heading: 'Cómo funciona',
      items: [
        {
          q: '¿Qué fuentes de métricas puedo conectar hoy?',
          a: 'Active Probe (pings HTTP/HTTPS, TCP y caducidad TLS sin claves), Glances (CPU, RAM, disco y contenedores), Portainer Swarm (réplicas de servicios), Cloudflare (GraphQL Analytics y LB con flujo DERIVED) y Zabbix 6/7 (discovery de hosts y triggers), todo desde /cms.',
        },
        {
          q: '¿Cómo diseño y organizo mi infraestructura?',
          a: 'Desde el editor CAD 2D con selección múltiple, zonas redimensionables, proyectos N:M, categorías en 4 dimensiones y arrastre directo en 3D con ajuste a rejilla.',
        },
        {
          q: '¿Cómo se conecta la documentación con el mapa 3D?',
          a: 'Cada proyecto, nodo y runbook Markdown en /docs incluye un mini-visor 3D integrado que filtra y enfoca automáticamente solo los servicios afectados.',
        },
        {
          q: '¿Puedo mostrar una demo pública sin exponer mi red?',
          a: 'Sí. Los visitantes ven una base de datos de demo aislada con tráfico simulado; al iniciar sesión pasas a tu infraestructura real y a los datos en vivo.',
        },
      ],
    },
    openSource: {
      kicker: 'CÓDIGO ABIERTO // APACHE 2.0',
      heading: 'Libre para autoalojar, creado en abierto por Cuti27',
      body: `Gratis para homelabs y uso comercial conservando <code class="${CODE_CLASS}">LICENSE</code> y <code class="${CODE_CLASS}">NOTICE</code>.`,
      sponsor: 'PATROCINAR EN GITHUB ->',
      star: 'DAR ESTRELLA',
    },
    finalCta: {
      kicker: '¿LISTO PARA MAPEAR TU INFRAESTRUCTURA?',
      heading: 'Prueba el visor 3D en vivo ahora mismo.',
      body: 'Explora la topología de demo interactiva sin registro o despliega tu propio contenedor en 60 segundos.',
      primary: 'ABRIR VISOR 3D ->',
      secondary: 'ABRIR ESPACIO',
      deploy: 'DESPLEGAR CON DOCKER',
    },
    footer: {
      copyright: 'ISOPULSE // APACHE 2.0 · © 2026 Cuti27',
      workspace: 'ESPACIO',
      viewer: 'VISOR',
      docs: 'DOCS',
      llms: 'LLMS.TXT',
      sitemap: 'SITEMAP',
      github: 'GITHUB',
    },
    units: {
      nodes: 'NODOS',
      edges: 'ENLACES',
      projects: 'PROYECTOS',
      runbooks: 'RUNBOOKS',
      zones: 'ZONAS',
      categories: 'CATEGORÍAS',
      sqliteWal: 'SQLITE WAL',
    },
  },
);
