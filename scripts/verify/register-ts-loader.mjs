// Registered via: node --import ./scripts/verify/register-ts-loader.mjs ...
import { register } from 'node:module';

register(new URL('./ts-resolve-hooks.mjs', import.meta.url));
