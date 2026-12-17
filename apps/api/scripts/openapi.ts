/**
 * Writes docs/api/openapi.json from the contracts and the route registry: `pnpm api:openapi`.
 * Run it after changing a contract or a business route; a test fails while the file is out of date.
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { OPENAPI_FILE, serialiseOpenApi } from '../src/openapi/file.js';
import { buildOpenApiDocument } from '../src/openapi/document.js';

const target = fileURLToPath(new URL(`../../../${OPENAPI_FILE}`, import.meta.url));
writeFileSync(target, serialiseOpenApi(buildOpenApiDocument()));
process.stdout.write(`Wrote ${OPENAPI_FILE}\n`);
