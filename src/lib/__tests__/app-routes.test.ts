import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** Every signed-in route needs a role guard: without one any signed-in account could open it (T8-43). */
describe('signed-in routes', () => {
  const source = readFileSync('src/App.tsx', 'utf8').replace(/\r\n/g, '\n');
  const start = source.indexOf('<Route element={<ProtectedRoute />}>');
  const block = source.slice(start, source.indexOf('\n      </Route>', start));
  const routes = [...block.matchAll(/<Route path="([^"]+)" element=\{(<\w+)(?: allowedRoles=\{\[([^\]]*)\]\})?/g)].map(([, path, element, roles]) => ({ path, element, roles }));

  it('all have a role guard with at least one role', () => {
    expect(routes.length).toBeGreaterThan(25);
    expect(routes.length).toBe((block.match(/<Route path=/g) ?? []).length);
    expect(routes.filter(route => route.element !== '<RoleGuard' || !route.roles?.trim())).toEqual([]);
  });
  it('are all covered by the browser access test', () => {
    const spec = readFileSync('e2e/signed-in-access.spec.ts', 'utf8');
    // The parameter route is the same page as its list and is opened in the accessibility test.
    expect(routes.map(route => route.path).filter(path => !path.includes(':') && !spec.includes(`'${path}'`))).toEqual([]);
  });
});
