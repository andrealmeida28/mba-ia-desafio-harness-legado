import { describe, expect, it } from 'vitest'
import { SuggestionService } from './suggestion-service'
import { TicketService } from './ticket-service'
import { UserRepository } from '../repositories/user-repository'

const tickets = {
  getById: async (_user: unknown, id: string) => ({ id, title: 'Erro no login', description: 'Não entra', customerId: 'c1' }),
} as unknown as TicketService

const usersWith = (user: { name: string } | null) => ({ findById: async () => user }) as unknown as UserRepository

describe('SuggestionService', () => {
  it('recusa cliente', async () => {
    const service = new SuggestionService(tickets, usersWith({ name: 'Maria' }))
    await expect(service.suggest({ id: 'c1', role: 'customer' }, 't1')).rejects.toMatchObject({ status: 403, code: 'forbidden' })
  })

  it('usa o nome do cliente e tem um texto para quando ele não existe', async () => {
    const agent = { id: 'a1', role: 'agent' } as const
    expect(await new SuggestionService(tickets, usersWith({ name: 'Maria' })).suggest(agent, 't1')).toContain('Olá, Maria!')
    expect(await new SuggestionService(tickets, usersWith(null)).suggest(agent, 't1')).toContain('Olá, cliente!')
  })
})
