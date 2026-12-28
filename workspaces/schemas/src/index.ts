// The guard comes first: a second copy of the package fails before any of its code runs.
import './leyyo/guard.ts';

export { schemaCatalog, type SchemaCatalog, type SchemaEntry } from './schema-catalog.ts';
