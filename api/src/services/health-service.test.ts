import { describe, expect, it } from 'vitest'
import { HealthService } from './health-service'

describe('HealthService', () => {
  it('passa quando o banco responde e rejeita quando não responde', async () => {
    await expect(new HealthService({ ping: async () => {} }).check()).resolves.toBeUndefined()
    const down = new HealthService({ ping: () => Promise.reject(new Error('banco fora')) })
    await expect(down.check()).rejects.toThrow('banco fora')
  })
})
