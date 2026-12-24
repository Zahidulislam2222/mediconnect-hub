import { defineConfig } from '@playwright/test';

export default defineConfig({ testDir: '.', outputDir: '../local/test-results', testMatch: '*.e2e.ts', timeout: 90_000, workers: 1, reporter: 'list', expect: { timeout: 15_000 } });
