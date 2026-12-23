// @ts-check
/**
 * `pnpm lint` runs ESLint through its public Node API instead of `bin/eslint.js` (23 Dec 2026, day 13).
 *
 * Measured on the whole repo (344 files, typed linting with projectService): through this API the
 * peak heap is about 1.9 GB and the run finishes under a 2 GB cap; ESLint 10.17's own launcher ran
 * out of memory even with 4 GB (it had needed --max-old-space-size=8192 since day 5). The cause in
 * the launcher was not found (the compile cache was ruled out). package.json caps this runner at
 * 4 GB, so a real growth in memory still fails loudly instead of being hidden by a larger cap.
 *
 * Arguments: files or folders (default "."), and --fix.
 */
import { ESLint } from 'eslint';

const args = process.argv.slice(2);
const fix = args.includes('--fix');
const patterns = args.filter((arg) => !arg.startsWith('--'));

const eslint = new ESLint({ fix });
const results = await eslint.lintFiles(patterns.length > 0 ? patterns : ['.']);
if (fix) await ESLint.outputFixes(results);

const formatter = await eslint.loadFormatter('stylish');
const output = await formatter.format(results);
if (output) process.stdout.write(output);

const failed = results.some((result) => result.errorCount > 0 || result.fatalErrorCount > 0);
process.exitCode = failed ? 1 : 0;
