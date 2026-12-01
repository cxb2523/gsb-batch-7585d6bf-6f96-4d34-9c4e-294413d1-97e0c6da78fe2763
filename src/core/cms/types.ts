import type { ExternalLink, TopologySchema } from '../telemetry/types';

export type CategoryDimension = 'environment' | 'provider' | 'service' | 'general';

export interface CmsCategory {
  id: string;
  name: string;
  dimension: CategoryDimension;
  /** Subtle semantic or neutral CAD accent hex */
  color: string;
  description?: string;
}

export interface CmsProject {
  id: string;
  name: string;
  code: string;
  repoUrl?: string;
  description?: string;
  categoryIds: string[];
  docsMarkdown: string;
  links?: ExternalLink[];
}

export interface CmsDocPage {
  id: string;
  title: string;
  summary?: string;
  categoryIds: string[];
  projectIds: string[];
  nodeIds: string[];
  docsMarkdown: string;
  links?: ExternalLink[];
  updatedAt: string;
}

export interface CmsState {
  version: number;
  updatedAt: string;
  topology: TopologySchema;
  categories: CmsCategory[];
  projects: CmsProject[];
  pages?: CmsDocPage[];
}

export interface LayoutPositionsPatch {
  nodes?: Array<{ id: string; position: [number, number] }>;
  groups?: Array<{ id: string; bounds: [number, number, number, number] }>;
}

/**
 * Immutable, layout-only view of a CMS state. Used to repaint the 3D engine
 * and to roll local coordinates back to the last confirmed save.
 */
export interface LayoutSnapshot {
  nodes: Array<{ id: string; position: [number, number] }>;
  groups: Array<{ id: string; bounds: [number, number, number, number] }>;
}

export interface TopologyFilterState {
  projectIds: string[];
  categoryIds: string[];
}
