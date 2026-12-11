import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const SRC_DIR = path.join(PROJECT_ROOT, 'src');
const MODULES_DIR = path.join(SRC_DIR, 'modules');
const MIDDLEWARES_DIR = path.join(SRC_DIR, 'middlewares');
const POSTMAN_FILE = path.join(PROJECT_ROOT, 'Retail POS.postman_collection.json');

const walkTsFiles = (dir: string): string[] => {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkTsFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      results.push(fullPath);
    }
  }
  return results;
};

const extractImports = (content: string): string[] => {
  const imports: string[] = [];
  const regex = /^\s*import\s+(?:type\s+)?[\s\S]*?\s+from\s+['"]([^'"]+)['"]/gm;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(content)) !== null) {
    if (match[1]) {
      imports.push(match[1]);
    }
  }
  return imports;
};

const normalizeRoutePath = (raw: string): string => {
  const cleaned = raw
    .replace(/\{\{baseUrl\}\}/g, '')
    .replace(/^https?:\/\/[^/]+/, '')
    .replace(/\?.*$/, '')
    .replace(/\/+/g, '/')
    .replace(/\/$/, '')
    .replace(/\/:[^/]+/g, '/:param')
    .replace(/\/\{\{[^}]+\}\}/g, '/:param')
    .replace(/\/barcode\/[^/]+$/g, '/barcode/:param')
    .replace(/\/invoice\/[^/]+$/g, '/invoice/:param')
    .replace(/\/\d+(?=\/|$)/g, '/:param');

  return cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
};

interface PostmanItem {
  name?: string;
  item?: PostmanItem[];
  request?: {
    method?: string;
    url?: string | { raw?: string };
  };
}

const collectPostmanRoutes = (items: PostmanItem[], out: Set<string>): void => {
  for (const item of items) {
    if (item.name && /\(Planned\)/i.test(item.name)) {
      continue;
    }
    if (item.item) {
      collectPostmanRoutes(item.item, out);
    }
    if (item.request?.method && item.request.url) {
      const rawUrl = typeof item.request.url === 'string' ? item.request.url : (item.request.url.raw ?? '');
      if (rawUrl) {
        out.add(`${item.request.method.toUpperCase()} ${normalizeRoutePath(rawUrl)}`);
      }
    }
  }
};

describe('5-layer architecture & style invariants', () => {
  it('forbids cross-module .model imports (including import type)', () => {
    const violations: string[] = [];
    for (const moduleName of fs.readdirSync(MODULES_DIR)) {
      const moduleDir = path.join(MODULES_DIR, moduleName);
      if (!fs.statSync(moduleDir).isDirectory()) {
        continue;
      }
      for (const file of walkTsFiles(moduleDir)) {
        const content = fs.readFileSync(file, 'utf8');
        for (const spec of extractImports(content)) {
          if (spec.endsWith('.model') && !spec.startsWith('./')) {
            violations.push(`${path.relative(PROJECT_ROOT, file)} -> ${spec}`);
          }
        }
      }
    }
    assert.deepEqual(violations, []);
  });

  it('forbids middlewares from importing db.config or any .model directly', () => {
    const violations: string[] = [];
    for (const file of walkTsFiles(MIDDLEWARES_DIR)) {
      const content = fs.readFileSync(file, 'utf8');
      for (const spec of extractImports(content)) {
        if (spec.includes('db.config') || spec.endsWith('.model')) {
          violations.push(`${path.relative(PROJECT_ROOT, file)} -> ${spec}`);
        }
      }
    }
    assert.deepEqual(violations, []);
  });

  it('forbids services from importing middlewares', () => {
    const violations: string[] = [];
    for (const file of walkTsFiles(MODULES_DIR)) {
      if (!file.endsWith('.service.ts')) {
        continue;
      }
      const content = fs.readFileSync(file, 'utf8');
      for (const spec of extractImports(content)) {
        if (spec.includes('/middlewares/')) {
          violations.push(`${path.relative(PROJECT_ROOT, file)} -> ${spec}`);
        }
      }
    }
    assert.deepEqual(violations, []);
  });

  it('keeps every router.<method>(...) declaration in .route.ts files on a single line', () => {
    const violations: string[] = [];
    for (const file of walkTsFiles(MODULES_DIR)) {
      if (!file.endsWith('.route.ts')) {
        continue;
      }
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      lines.forEach((line, index) => {
        if (/^\s*router\.(get|post|put|patch|delete)\(/.test(line) && !line.trim().endsWith(');')) {
          violations.push(`${path.relative(PROJECT_ROOT, file)}:${index + 1}`);
        }
      });
    }
    assert.deepEqual(violations, []);
  });

  it('matches all implemented backend routes with Retail POS.postman_collection.json when present', (t) => {
    if (!fs.existsSync(POSTMAN_FILE)) {
      t.skip('Retail POS.postman_collection.json is not present in this checkout');
      return;
    }

    const backendRoutes = new Set<string>();
    const appContent = fs.readFileSync(path.join(SRC_DIR, 'app.ts'), 'utf8');
    if (appContent.includes("app.get('/api/health'")) {
      backendRoutes.add('GET /api/health');
    }

    for (const moduleName of fs.readdirSync(MODULES_DIR)) {
      const routeFile = path.join(MODULES_DIR, moduleName, `${moduleName}.route.ts`);
      if (!fs.existsSync(routeFile)) {
        continue;
      }
      const prefix = moduleName === 'auth' ? '/api/auth' : '/api';
      const content = fs.readFileSync(routeFile, 'utf8');
      const regex = /router\.(get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]/g;
      let match: RegExpExecArray | null;
      while ((match = regex.exec(content)) !== null) {
        const method = match[1]?.toUpperCase();
        const routePath = match[2];
        if (method && routePath) {
          backendRoutes.add(`${method} ${normalizeRoutePath(`${prefix}${routePath}`)}`);
        }
      }
    }

    const postmanJson = JSON.parse(fs.readFileSync(POSTMAN_FILE, 'utf8')) as {
      item?: PostmanItem[];
    };
    const postmanRoutes = new Set<string>();
    collectPostmanRoutes(postmanJson.item ?? [], postmanRoutes);

    const missingInPostman = [...backendRoutes].filter((route) => !postmanRoutes.has(route)).sort();
    const missingInBackend = [...postmanRoutes].filter((route) => !backendRoutes.has(route)).sort();

    assert.deepEqual(missingInPostman, []);
    assert.deepEqual(missingInBackend, []);
    assert.ok(backendRoutes.size >= 78);
  });
});
