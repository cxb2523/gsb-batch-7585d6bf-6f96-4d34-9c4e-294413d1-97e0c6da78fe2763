import { landingCopy, localizePath, type Locale } from './index';
import { guideCopy, mcpClientConfig } from './guide';

const SITE_URL = (process.env.ISOPULSE_SITE_URL || 'https://isopulse.cutillaslab.xyz').replace(
  /\/+$/,
  '',
);
const REPO_URL = 'https://github.com/cuti27/isoPulse';

export type PublicMarkdownRoute = '/' | '/landing' | '/guide';

export function isPublicMarkdownRoute(routePath: string): routePath is PublicMarkdownRoute {
  return routePath === '/' || routePath === '/landing' || routePath === '/guide';
}

function parseQuality(params: string[]): number {
  for (const param of params) {
    const [key, rawVal] = param.split('=').map((part) => part.trim().toLowerCase());
    if (key === 'q' && rawVal !== undefined) {
      const parsed = Number.parseFloat(rawVal);
      if (!Number.isNaN(parsed)) {
        return Math.max(0, Math.min(1, parsed));
      }
    }
  }
  return 1;
}

/**
 * RFC 9110 Accept header negotiation for Cloudflare "Markdown for Agents".
 * Returns true when the client explicitly asks for `text/markdown` with q > 0
 * and does not strictly prefer `text/html` over it.
 */
export function wantsMarkdown(acceptHeader: string | null): boolean {
  if (!acceptHeader) return false;
  let markdownQ = -1;
  let htmlQ = -1;

  for (const rawEntry of acceptHeader.split(',')) {
    const parts = rawEntry
      .split(';')
      .map((part) => part.trim())
      .filter(Boolean);
    if (parts.length === 0) continue;
    const mediaType = parts[0].toLowerCase();
    const q = parseQuality(parts.slice(1));

    if (mediaType === 'text/markdown') {
      markdownQ = Math.max(markdownQ, q);
    } else if (mediaType === 'text/html' || mediaType === 'application/xhtml+xml') {
      htmlQ = Math.max(htmlQ, q);
    }
  }

  if (markdownQ <= 0) return false;
  if (htmlQ > markdownQ) return false;
  return true;
}

function stripInlineHtml(input: string): string {
  return input
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function renderLandingMarkdown(locale: Locale): string {
  const copy = landingCopy[locale];
  const canonicalUrl = `${SITE_URL}${localizePath('/', locale)}`;
  const guideUrl = `${SITE_URL}${localizePath('/guide', locale)}`;

  const lines: string[] = [
    `# ${copy.hero.title}`,
    '',
    `> ${copy.hero.subtitleLead} ${copy.hero.subtitleBody}`,
    '',
    `- **Canonical URL:** ${canonicalUrl}`,
    `- **Documentation & Setup Guide:** ${guideUrl}`,
    `- **Repository:** ${REPO_URL}`,
    `- **License:** Apache-2.0 (Cuti27)`,
    `- **LLMs Summary:** ${SITE_URL}/llms.txt`,
    '',
    `## ${copy.capabilities.heading}`,
    '',
    ...copy.capabilities.items.map((item) => `- **${item.title}:** ${item.body}`),
    '',
    `## ${copy.modules.heading}`,
    '',
    ...copy.modules.items.map(
      (item) => `- **${item.title}** (\`${localizePath(item.path, locale)}\`): ${item.body}`,
    ),
    '',
    `## ${copy.deploy.heading}`,
    '',
    stripInlineHtml(copy.deploy.body),
    '',
    ...copy.deploy.bullets.map((bullet) => `- ${bullet}`),
    '',
    '```yaml',
    'services:',
    '  isopulse:',
    '    image: ghcr.io/cuti27/isopulse:latest',
    '    ports:',
    '      - "4321:4321"',
    '    volumes:',
    '      - isopulse-data:/app/data',
    '    environment:',
    '      - ISOPULSE_AUTH_ENABLED=true',
    '      - ISOPULSE_ADMIN_PASSWORD=change-me-in-prod',
    '',
    'volumes:',
    '  isopulse-data:',
    '```',
    '',
    `## ${copy.faq.heading}`,
    '',
    ...copy.faq.items.flatMap((faq) => [`### ${faq.q}`, '', faq.a, '']),
    `## ${copy.openSource.heading}`,
    '',
    stripInlineHtml(copy.openSource.body),
    '',
  ];

  return lines.join('\n');
}

export function renderGuideMarkdown(locale: Locale): string {
  const copy = guideCopy[locale];
  const { solo, team, editor, organization, viewer, docs, providers, reference, mcp } =
    copy.sections;
  const canonicalUrl = `${SITE_URL}${localizePath('/guide', locale)}`;

  const lines: string[] = [
    `# ${copy.title}`,
    '',
    `> ${copy.subtitle}`,
    '',
    `- **Canonical URL:** ${canonicalUrl}`,
    `- **Repository:** ${REPO_URL}`,
    `- **License:** Apache-2.0 (Cuti27)`,
    '',
    `## ${solo.num}. ${solo.title}`,
    '',
    solo.lead,
    '',
    ...solo.steps.map((step, i) => `${i + 1}. ${step}`),
    '',
    '```yaml',
    'services:',
    '  isopulse:',
    '    image: ghcr.io/cuti27/isopulse:latest',
    '    restart: unless-stopped',
    '    ports:',
    '      - "4321:4321"',
    '    volumes:',
    '      - isopulse-data:/app/data',
    '    environment:',
    '      - ISOPULSE_PUBLIC_LANDING=false',
    '      - ISOPULSE_AUTH_ENABLED=false',
    '',
    'volumes:',
    '  isopulse-data:',
    '```',
    '',
    `> ${solo.tip}`,
    '',
    `## ${team.num}. ${team.title}`,
    '',
    team.lead,
    '',
    ...team.steps.map((step, i) => `${i + 1}. ${step}`),
    '',
    '```bash',
    'openssl rand -hex 32',
    '```',
    '',
    '```yaml',
    'services:',
    '  isopulse:',
    '    image: ghcr.io/cuti27/isopulse:latest',
    '    restart: unless-stopped',
    '    ports:',
    '      - "4321:4321"',
    '    volumes:',
    '      - isopulse-data:/app/data',
    '    environment:',
    '      - ISOPULSE_PUBLIC_LANDING=false',
    '      - ISOPULSE_AUTH_ENABLED=true',
    '      - ISOPULSE_PUBLIC_READ=false',
    '      - ISOPULSE_ADMIN_USER=admin',
    '      - ISOPULSE_ADMIN_PASSWORD=change-me-in-prod',
    '      - ISOPULSE_SECRET_KEY=replace-with-32-plus-char-random-key',
    '',
    'volumes:',
    '  isopulse-data:',
    '```',
    '',
    `### ${team.rolesTitle}`,
    '',
    ...team.roles.map(([role, desc]) => `- **${role}:** ${desc}`),
    '',
    `> ${team.publicDemoNote}`,
    '',
    `## ${editor.num}. ${editor.title}`,
    '',
    editor.lead,
    '',
    ...editor.steps.map((step) => `- **${step.title}:** ${step.body}`),
    '',
    `## ${organization.num}. ${organization.title}`,
    '',
    organization.lead,
    '',
    ...organization.dimensions.map(([dim, desc]) => `- **${dim}:** ${desc}`),
    '',
    `> ${organization.projectTip}`,
    '',
    `## ${viewer.num}. ${viewer.title}`,
    '',
    viewer.lead,
    '',
    ...viewer.items.map((item) => `- **${item.title}:** ${item.body}`),
    '',
    `## ${docs.num}. ${docs.title}`,
    '',
    docs.lead,
    '',
    ...docs.points.map((point) => `- ${point}`),
    '',
    `## ${providers.num}. ${providers.title}`,
    '',
    providers.lead,
    '',
    `### ${providers.workflowTitle}`,
    '',
    ...providers.workflow.map((step, i) => `${i + 1}. ${step}`),
    '',
    ...providers.items.flatMap((provider) => [
      `### ${provider.title} (${provider.badge})`,
      '',
      provider.summary,
      '',
      ...provider.fields.map(([label, val]) => `- **${label}:** ${val}`),
      '',
      '```text',
      provider.snippet,
      '```',
      '',
    ]),
    `> **${providers.vaultTitle}:** ${providers.vaultBody}`,
    '',
    `## ${reference.num}. ${reference.title}`,
    '',
    `### ${reference.envTitle}`,
    '',
    ...reference.envRows.map(([envLine, desc]) => `- \`${envLine}\` — ${desc}`),
    '',
    `### ${reference.apiTitle}`,
    '',
    ...reference.apiRows.map(([endpoint, desc]) => `- \`${endpoint}\` — ${desc}`),
    '',
    `## ${mcp.num}. ${mcp.title}`,
    '',
    mcp.lead,
    '',
    `### ${mcp.enableTitle}`,
    '',
    ...mcp.enableSteps.map((step, i) => `${i + 1}. ${step}`),
    '',
    `### ${mcp.scopesTitle}`,
    '',
    ...mcp.scopes.flatMap((scope) => [
      `- **${scope.name}:** ${scope.summary}`,
      `  - ${mcp.toolsLabel}: ${scope.tools.map((tool) => `\`${tool}\``).join(', ')}`,
      ...(scope.resources.length > 0
        ? [`  - ${mcp.resourcesLabel}: ${scope.resources.join(', ')}`]
        : []),
    ]),
    '',
    '```json',
    ...mcpClientConfig.split('\n'),
    '```',
    '',
    `> **${mcp.layoutTitle}:** ${mcp.layoutBody}`,
    '',
    `> **${mcp.auditTitle}:** ${mcp.auditBody}`,
    '',
    `> ${mcp.tip}`,
    '',
  ];

  return lines.join('\n');
}

export function buildAgentDiscoveryLinks(locale: Locale): string {
  const guidePath = localizePath('/guide', locale);
  return [
    `<${guidePath}>; rel="service-doc"; type="text/html"`,
    `</llms.txt>; rel="describedby"; type="text/plain"`,
    `</sitemap.xml>; rel="sitemap"; type="application/xml"`,
  ].join(', ');
}

export function buildPublicMarkdownResponse(
  routePath: PublicMarkdownRoute,
  locale: Locale,
  method: string,
): Response {
  const canonicalPath = routePath === '/guide' ? '/guide' : '/';
  const canonicalUrl = `${SITE_URL}${localizePath(canonicalPath, locale)}`;
  const body = routePath === '/guide' ? renderGuideMarkdown(locale) : renderLandingMarkdown(locale);
  const estimatedTokens = Math.max(1, Math.ceil(body.length / 4));
  const links = `<${canonicalUrl}>; rel="canonical", ${buildAgentDiscoveryLinks(locale)}`;

  return new Response(method === 'HEAD' ? null : body, {
    status: 200,
    headers: {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
      Vary: 'Accept, Accept-Language',
      'x-markdown-tokens': String(estimatedTokens),
      'Content-Signal': 'ai-train=yes, search=yes, ai-input=yes',
      Link: links,
    },
  });
}

export function withPublicAgentHeaders(response: Response, locale: Locale): Response {
  const headers = new Headers(response.headers);
  const existingVary = headers.get('Vary');
  if (!existingVary) {
    headers.set('Vary', 'Accept');
  } else {
    const parts = existingVary.split(',').map((p) => p.trim().toLowerCase());
    if (!parts.includes('accept')) {
      headers.set('Vary', `${existingVary}, Accept`);
    }
  }
  const discoveryLinks = buildAgentDiscoveryLinks(locale);
  const existingLink = headers.get('Link');
  headers.set('Link', existingLink ? `${existingLink}, ${discoveryLinks}` : discoveryLinks);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
