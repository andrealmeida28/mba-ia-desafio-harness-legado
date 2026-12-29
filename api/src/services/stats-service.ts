import { StatsRepository } from '../repositories/stats-repository'

export class StatsService {
  constructor(private stats: StatsRepository) {}

  async getTicketStats() {
    const [statusRows, categoryRows, priorityRows] = await Promise.all([
      this.stats.countByStatus(),
      this.stats.countByCategory(),
      this.stats.countByPriority(),
    ])

    const byStatus = { open: 0, in_progress: 0, resolved: 0 }
    for (const { value, total } of statusRows) byStatus[value] = total

    const byCategory = { billing: 0, technical: 0, account: 0, other: 0, untriaged: 0 }
    for (const { value, total } of categoryRows) byCategory[value || 'untriaged'] = total

    const byPriority = { low: 0, medium: 0, high: 0, urgent: 0, untriaged: 0 }
    for (const { value, total } of priorityRows) byPriority[value || 'untriaged'] = total

    return { byStatus, byCategory, byPriority }
  }
}
