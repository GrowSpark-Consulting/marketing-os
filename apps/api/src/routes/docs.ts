/**
 * GET /api/v1/openapi.json and GET /api/v1/docs (Week 1 plan day 7). Public, no sign-in: they show
 * the API's shape, never data. Served on local and staging; off in production (server.ts), where
 * the frontend builds against staging and the committed docs/api/openapi.json.
 */
import { Router } from 'express';
import { buildOpenApiDocument } from '../openapi/document.js';
import { renderDocsPage } from '../openapi/docs-page.js';

export function docsRouter(): Router {
  const document = buildOpenApiDocument();
  const page = renderDocsPage(document);
  const router = Router();
  router.get('/openapi.json', (_req, res) => {
    res.json(document);
  });
  router.get('/docs', (_req, res) => {
    res.type('html').send(page);
  });
  return router;
}
