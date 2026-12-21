import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  use: {
    baseURL: `http://127.0.0.1:${process.env.AEROFLOW_PORT ?? 3000}`,
    screenshot: 'only-on-failure',
  },
});
