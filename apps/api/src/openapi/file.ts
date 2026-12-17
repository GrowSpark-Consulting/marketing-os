/** The committed OpenAPI file (repository-relative) and its exact serialisation. */
export const OPENAPI_FILE = 'docs/api/openapi.json';

export function serialiseOpenApi(document: unknown): string {
  return `${JSON.stringify(document, null, 2)}\n`;
}
