import { z } from 'zod'

/** Vazia conta como ausente, como nos exemplos do .env.example. */
const comPadrao = (padrao: string) =>
  z
    .string()
    .optional()
    .transform((valor) => valor || padrao)

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  WEB_ORIGIN: z.string().min(1).default('http://localhost:5173'),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: comPadrao('4000'),
  JWT_SECRET: comPadrao('dev-secret'),
  UPLOAD_DIR: comPadrao('/tmp/balcao/uploads'),
  TRIAGE_INTERVAL_MS: comPadrao('2000').transform(Number),
  // só 'openai' liga a IA real; qualquer outro valor é o modo fake
  AI_MODE: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
})

export const env = schema.parse(process.env)

export const API_URL = `http://localhost:${env.PORT}`
