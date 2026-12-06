import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    testTimeout: 30000,
    hookTimeout: 60000,
    fileParallelism: false,
    env: {
      NODE_ENV: 'test',
      USE_EMBEDDED_PG: 'true',
      EMBEDDED_PG_PORT: '15439',
      EMBEDDED_PG_DATA_DIR: '.pgdata-test',
      DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:15439/callflow_crm_test?schema=public',
    },
  },
});
