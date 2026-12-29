import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    // fixo, para o resultado não depender do shell; nenhum teste unitário abre conexão
    env: {
      DATABASE_URL: 'postgresql://sem-banco',
      AI_MODE: 'fake',
    },
  },
})
