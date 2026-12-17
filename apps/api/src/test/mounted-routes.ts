/**
 * Lists every route mounted in an Express 5 app (method + full path), by walking the router stack.
 * Used by the isolation suite to prove that no business route exists outside the route registry.
 *
 * It reads router internals (`layer.route`, `layer.handle.stack`, `layer.rawPath`, router 2.x), so it
 * throws when the shape is not what it expects instead of quietly returning nothing.
 */
import type { Express } from 'express';

export interface MountedRoute {
  method: string;
  path: string;
}

interface LayerLike {
  rawPath?: unknown;
  route?: { path: unknown; methods: Record<string, boolean> };
  handle?: { stack?: unknown };
}

function join(prefix: string, path: string): string {
  const joined = `${prefix}/${path}`.replace(/\/+/g, '/');
  return joined.length > 1 ? joined.replace(/\/$/, '') : joined;
}

function walk(stack: readonly LayerLike[], prefix: string, out: MountedRoute[]): void {
  for (const layer of stack) {
    if (layer.route !== undefined) {
      if (typeof layer.route.path !== 'string') {
        throw new Error(`Unsupported route path under ${prefix}: only string paths are allowed.`);
      }
      for (const [method, on] of Object.entries(layer.route.methods)) {
        if (on && method !== '_all') {
          out.push({ method: method.toUpperCase(), path: join(prefix, layer.route.path) });
        }
      }
      continue;
    }
    const nested = layer.handle?.stack;
    if (Array.isArray(nested)) {
      const raw = layer.rawPath;
      if (raw !== undefined && typeof raw !== 'string') {
        throw new Error(`Unsupported mount path under ${prefix}: only string paths are allowed.`);
      }
      walk(nested as LayerLike[], raw === undefined ? prefix : join(prefix, raw), out);
    }
  }
}

export function mountedRoutes(app: Express): MountedRoute[] {
  const router = (app as unknown as { router?: { stack?: unknown } }).router;
  if (router === undefined || !Array.isArray(router.stack)) {
    throw new Error('Cannot read the Express router stack (Express 5 / router 2.x expected).');
  }
  const out: MountedRoute[] = [];
  walk(router.stack as LayerLike[], '', out);
  if (out.length === 0) throw new Error('No routes found: the router internals changed.');
  return out;
}
