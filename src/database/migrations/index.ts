import type { Migration } from '../migrator.js';
import { initialSchema } from './001-initial-schema.js';

/** Forward-only, applied in this order. Never edit an applied migration; add a new one. */
export const MIGRATIONS: readonly Migration[] = [initialSchema];
