// The showcase's nginx sets Cache-Control; pages must carry no-transform so the edge proxy cannot inject its
// analytics beacon (privacy gate T7-1), while fingerprinted assets stay long-lived and cacheable.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const conf = readFileSync(resolve(__dirname, '../../../deploy/shared-vps/nginx.conf'), 'utf8');
const map = conf.slice(conf.indexOf('map $uri $showcase_cache_control'), conf.indexOf('}', conf.indexOf('map $uri $showcase_cache_control')));

describe('showcase cache headers', () => {
  it('pages are no-store and no-transform', () => {
    expect(map).toMatch(/default "no-store, no-transform";/);
  });
  it('fingerprinted assets stay immutable', () => {
    expect(map).toMatch(/~\^\/assets\/ "public, max-age=31536000, immutable";/);
  });
  it('the header is sent on every response, including errors', () => {
    expect(conf).toMatch(/add_header Cache-Control \$showcase_cache_control always;/);
  });
});
