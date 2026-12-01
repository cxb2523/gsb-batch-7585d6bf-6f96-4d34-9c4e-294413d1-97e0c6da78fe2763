/// <reference types="astro/client" />

declare namespace App {
  interface Locals {
    authEnabled: boolean;
    publicRead: boolean;
    locale: 'en' | 'es';
    i18nRewritten?: boolean;
    user: {
      id: string;
      username: string;
      displayName: string;
      role: 'admin' | 'editor' | 'viewer';
    } | null;
  }
}
