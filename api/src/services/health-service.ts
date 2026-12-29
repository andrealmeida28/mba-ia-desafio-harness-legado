import { HealthRepository } from '../repositories/health-repository'

export class HealthService {
  constructor(private database: HealthRepository) {}

  /** Rejeita se o banco não responder. */
  async check() {
    await this.database.ping()
  }
}
