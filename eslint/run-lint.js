// @ts-check
/**
 * `pnpm lint` runs ESLint through its public Node API instead of `bin/eslint.js` (23 Dec 2026, day 13).
 *
 * Memory: typed linting (projectService) keeps one TypeScript program per tsconfig for the whole
 * run, and each package's program also loads the source of the workspace packages it imports. In one
 * process the whole repo needed --max-old-space-size=8192 since day 5; locally a single in-process run
 * peaked near 1.9 GB, but on CI (Linux) it ran out of memory at 4 GB. So a full run lints each
 * workspace package (and the root files) in its own child process, one after the other, each with
 * the same 4 GB cap from package.json: a real growth in memory still fails loudly instead of being
 * hidden by a larger cap.
 *
 * Arguments: files or folders (lints just those, in this process), and --fix.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const fix = args.includes('--fix');
const patterns = args.filter((arg) => !arg.startsWith('--'));

/** Developer B lints these with the Next.js config (also ignored in eslint.config.js). */
const NOT_OURS = new Set(['apps/web', 'apps/sites']);
const TOP_LEVEL_SKIP = new Set(['apps', 'packages', 'node_modules', '.git']);

/** Each workspace package, then the root files: the units a full run lints one by one. */
function groups() {
  const dirs = (parent) =>
    readdirSync(join(repoRoot, parent), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `${parent}/${entry.name}`);
  const packages = [
    ...dirs('apps'),
    ...dirs('packages').filter((dir) => dir !== 'packages/connectors'),
    ...(existsSync(join(repoRoot, 'packages/connectors')) ? dirs('packages/connectors') : []),
  ].filter((dir) => !NOT_OURS.has(dir));
  // Root folders and script files (passing a JSON or Markdown file by name makes ESLint warn).
  const rootEntries = readdirSync(repoRoot, { withFileTypes: true })
    .filter((entry) => !TOP_LEVEL_SKIP.has(entry.name))
    .filter((entry) => entry.isDirectory() || /\.(?:[cm]?js|[cm]?ts)$/.test(entry.name))
    .map((entry) => entry.name);
  return [...packages.map((dir) => [dir]), rootEntries];
}

async function lint(targets) {
  const eslint = new ESLint({ fix, cwd: repoRoot, errorOnUnmatchedPattern: false });
  const results = await eslint.lintFiles(targets);
  if (fix) await ESLint.outputFixes(results);
  const formatter = await eslint.loadFormatter('stylish');
  const output = await formatter.format(results);
  if (output) process.stdout.write(output);
  return results.some((result) => result.errorCount > 0 || result.fatalErrorCount > 0);
}

if (patterns.length > 0) {
  process.exitCode = (await lint(patterns)) ? 1 : 0;
} else {
  let failed = false;
  for (const targets of groups()) {
    const child = spawnSync(
      process.execPath,
      [...process.execArgv, fileURLToPath(import.meta.url), ...targets, ...(fix ? ['--fix'] : [])],
      { cwd: repoRoot, stdio: 'inherit' },
    );
    if (child.status !== 0) {
      failed = true;
      if (child.status === null || child.status > 1) {
        process.stderr.write(
          `ESLint stopped on ${targets.join(' ')} (exit ${String(child.status ?? child.signal)})\n`,
        );
      }
    }
  }
  process.exitCode = failed ? 1 : 0;
}
