/**
 * /api/v1/docs: a readable page made from the OpenAPI document. Plain HTML and inline CSS, no
 * JavaScript and nothing loaded from other sites, so the API's origin runs no third-party code. For
 * an interactive client, load /api/v1/openapi.json into any OpenAPI tool.
 */
type JsonObject = Record<string, unknown>;

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function json(value: unknown): string {
  return `<pre>${escapeHtml(JSON.stringify(value, null, 2))}</pre>`;
}

function contentSchema(container: unknown): unknown {
  const content = (container as { content?: Record<string, { schema?: unknown }> } | undefined)
    ?.content;
  return content?.['application/json']?.schema;
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

export function renderDocsPage(document: JsonObject): string {
  const info = document.info as { title: string; version: string; description: string };
  const paths = document.paths as Record<string, Record<string, JsonObject>>;
  const byTag = new Map<string, string[]>();
  for (const [path, item] of Object.entries(paths)) {
    for (const method of METHODS) {
      const op = item[method];
      if (op === undefined) continue;
      const tag = (op.tags as string[] | undefined)?.[0] ?? 'Other';
      const params = (op.parameters as JsonObject[] | undefined) ?? [];
      const responses = op.responses as Record<string, unknown>;
      const success = Object.keys(responses).find((status) => status.startsWith('2')) ?? '';
      const errors = Object.keys(responses).filter((status) => !status.startsWith('2'));
      const body = contentSchema(op.requestBody);
      const result = contentSchema(responses[success]);
      const section = [
        `<details id="${escapeHtml(String(op.operationId))}"><summary><code class="m ${method}">${method.toUpperCase()}</code> <code>${escapeHtml(path)}</code> ${escapeHtml(String(op.summary))}</summary>`,
        `<p>${escapeHtml(typeof op.description === 'string' ? op.description : '')}</p>`,
        params.length === 0
          ? ''
          : `<p><b>Parameters</b></p><ul>${params
              .map(
                (p) =>
                  `<li><code>${escapeHtml(String(p.name))}</code> (${escapeHtml(String(p.in))}${p.required === true ? ', required' : ''}) <code>${escapeHtml(JSON.stringify(p.schema))}</code></li>`,
              )
              .join('')}</ul>`,
        body === undefined ? '' : `<p><b>Request body</b></p>${json(body)}`,
        `<p><b>${escapeHtml(success)}</b>${result === undefined ? ' (no body)' : ''}</p>`,
        result === undefined ? '' : json(result),
        errors.length === 0
          ? ''
          : `<p><b>Errors</b> ${escapeHtml(errors.join(', '))} (error format below)</p>`,
        '</details>',
      ].join('\n');
      byTag.set(tag, [...(byTag.get(tag) ?? []), section]);
    }
  }
  const components = document.components as { responses: { Error: unknown } };
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(info.title)} ${escapeHtml(info.version)}</title>
<style>
body{font:15px/1.5 system-ui,sans-serif;max-width:1000px;margin:2rem auto;padding:0 1rem;color:#1a1a1a}
h2{margin-top:2rem;border-bottom:1px solid #ddd}
details{border:1px solid #e3e3e3;border-radius:6px;margin:.4rem 0;padding:.4rem .7rem}
summary{cursor:pointer}
pre{background:#f6f8fa;padding:.6rem;overflow:auto;font-size:13px}
code.m{display:inline-block;min-width:4.2em;text-align:center;border-radius:4px;color:#fff;font-weight:600}
.get{background:#2f6f3e}.post{background:#1d4f91}.put{background:#7a4f00}.patch{background:#6b3f91}.delete{background:#9b1c1c}
</style>
</head>
<body>
<h1>${escapeHtml(info.title)} <small>${escapeHtml(info.version)}</small></h1>
${info.description
  .split('\n\n')
  .map((p) => `<p>${escapeHtml(p)}</p>`)
  .join('\n')}
<p>Machine-readable: <a href="openapi.json">openapi.json</a> (OpenAPI 3.1). Authorization: <code>Bearer &lt;Clerk session token&gt;</code>.</p>
${[...byTag.entries()].map(([tag, sections]) => `<h2>${escapeHtml(tag)}</h2>\n${sections.join('\n')}`).join('\n')}
<h2>Error format</h2>
${json(contentSchema(components.responses.Error))}
</body>
</html>
`;
}
