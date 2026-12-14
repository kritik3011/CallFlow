import dotenv from 'dotenv';
import path from 'path';
import { z } from 'zod';

dotenv.config({ path: path.resolve(process.cwd(), '../.env') });
dotenv.config();

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(14850),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  DATABASE_URL: z
    .string()
    .default('postgresql://postgres:postgres@127.0.0.1:15433/callflow_crm?schema=public'),
  USE_EMBEDDED_PG: z
    .string()
    .optional()
    .transform((v) => v !== 'false'),
  EMBEDDED_PG_PORT: z.coerce.number().int().positive().default(15433),
  EMBEDDED_PG_DATA_DIR: z.string().default('.pgdata'),
  JWT_ACCESS_SECRET: z.string().min(16).default('callflow-dev-access-secret-key-2026'),
  JWT_REFRESH_SECRET: z.string().min(16).default('callflow-dev-refresh-secret-key-2026'),
  JWT_ACCESS_EXPIRES_IN: z.string().default('15m'),
  JWT_REFRESH_EXPIRES_IN: z.string().default('7d'),
  MAX_UPLOAD_SIZE_MB: z.coerce.number().positive().default(20),
  CORS_ORIGIN: z.string().default('http://127.0.0.1:15173'),
  PUBLIC_SERVER_URL: z.string().optional(),
  RENDER_EXTERNAL_URL: z.string().optional(),
  COMPANION_APK_URL: z.string().optional(),
  RECORDINGS_DIR: z.string().optional(),
  RECORDINGS_ENCRYPTION_KEY: z.string().optional(),
});

export const env = envSchema.parse(process.env);
process.env.DATABASE_URL = env.DATABASE_URL;
