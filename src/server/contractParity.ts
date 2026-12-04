import fs from 'node:fs';
import path from 'node:path';

export interface RouteDescriptor {
  file: string;
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  path: string;
}

export interface OpenApiParityReport {
  totalLiveRoutes: number;
  documentedPathsCount: number;
  missingRoutes: RouteDescriptor[];
}

const ROUTER_CALL_REGEX =
  /[A-Za-z0-9_]*[Rr]outer\.(get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]/g;

export function normalizeExpressPathToOpenApi(expressPath: string): string {
  return expressPath.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
}

export function extractExpressRoutePairsFromSource(
  sourceText: string,
  fileName = 'unknown.ts'
): RouteDescriptor[] {
  const routes: RouteDescriptor[] = [];
  const regex = new RegExp(ROUTER_CALL_REGEX.source, 'g');
  let match: RegExpExecArray | null;
  while ((match = regex.exec(sourceText)) !== null) {
    const method = match[1].toLowerCase() as RouteDescriptor['method'];
    const openApiPath = normalizeExpressPathToOpenApi(match[2]);
    routes.push({
      file: fileName,
      method,
      path: openApiPath,
    });
  }
  return routes;
}

export function findOpenApiRouteGaps(
  descriptors: RouteDescriptor[],
  openApiPaths: Record<string, Record<string, unknown>>
): OpenApiParityReport {
  const missingRoutes: RouteDescriptor[] = [];

  for (const descriptor of descriptors) {
    const pathEntry = openApiPaths[descriptor.path];
    if (!pathEntry || !Object.prototype.hasOwnProperty.call(pathEntry, descriptor.method)) {
      missingRoutes.push(descriptor);
    }
  }

  return {
    totalLiveRoutes: descriptors.length,
    documentedPathsCount: Object.keys(openApiPaths).length,
    missingRoutes,
  };
}

export function auditServerOpenApiParity(
  openApiPaths: Record<string, Record<string, unknown>>,
  serverDir = path.resolve(process.cwd(), 'src/server')
): OpenApiParityReport {
  if (!fs.existsSync(serverDir)) {
    throw new Error(`Server directory not found for OpenAPI parity check: ${serverDir}`);
  }

  const allDescriptors: RouteDescriptor[] = [];
  const files = fs
    .readdirSync(serverDir)
    .filter((f) => f.endsWith('.ts'))
    .sort();

  for (const file of files) {
    const content = fs.readFileSync(path.join(serverDir, file), 'utf8');
    allDescriptors.push(...extractExpressRoutePairsFromSource(content, file));
  }

  return findOpenApiRouteGaps(allDescriptors, openApiPaths);
}
