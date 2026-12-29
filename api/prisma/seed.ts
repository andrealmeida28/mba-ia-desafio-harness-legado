import { PrismaClient } from '@prisma/client'
import bcrypt from 'bcryptjs'

// Pode rodar quantas vezes for preciso: só insere o que falta e nunca altera o que já existe.
// Usuários são reconhecidos pelo e-mail; chamados e respostas, pelos ids fixos abaixo.
const prisma = new PrismaClient()

const ACCOUNTS = [
  { name: 'Admin', email: 'admin@balcao.dev', password: 'Admin@123', role: 'admin' },
  { name: 'Ana Atendente', email: 'agente@balcao.dev', password: 'Agente@123', role: 'agent' },
  { name: 'Carlos Cliente', email: 'cliente@balcao.dev', password: 'Cliente@123', role: 'customer' },
] as const

const TICKET_BOLETO = '5eed0000-0000-4000-8000-000000000001'
const TICKET_PERFIL = '5eed0000-0000-4000-8000-000000000002'
const TICKET_SENHA = '5eed0000-0000-4000-8000-000000000003'
const REPLY_PERFIL = '5eed0000-0000-4000-9000-000000000001'
const REPLY_SENHA = '5eed0000-0000-4000-9000-000000000002'
const REPLY_OBRIGADO = '5eed0000-0000-4000-9000-000000000003'

async function main() {
  const emails = ACCOUNTS.map((a) => a.email)
  const existing = await prisma.user.findMany({ where: { email: { in: emails } }, select: { email: true } })
  const missing = ACCOUNTS.filter((a) => !existing.some((u) => u.email === a.email))
  // fora da transação, porque o hash é lento
  const newUsers = await Promise.all(
    missing.map(async ({ password, ...account }) => ({ ...account, passwordHash: await bcrypt.hash(password, 10) })),
  )

  // horários distintos mantêm a ordem da lista e da conversa
  const now = Date.now()
  const secondsAgo = (seconds: number) => new Date(now - seconds * 1000)

  // tudo ou nada: uma seed interrompida não deixa o banco pela metade
  await prisma.$transaction(
    async (tx) => {
      await tx.user.createMany({ data: newUsers, skipDuplicates: true })
      const users = await tx.user.findMany({ where: { email: { in: emails } }, select: { id: true, email: true } })
      const idOf = (email: (typeof emails)[number]) => users.find((u) => u.email === email)!.id
      const agentId = idOf('agente@balcao.dev')
      const customerId = idOf('cliente@balcao.dev')

      await tx.ticket.createMany({
        skipDuplicates: true,
        data: [
          {
            id: TICKET_BOLETO,
            title: 'Não consigo emitir a segunda via do boleto',
            description: 'Quando clico em segunda via aparece uma tela em branco. Preciso pagar até sexta.',
            customerId,
            createdAt: secondsAgo(6),
          },
          {
            id: TICKET_PERFIL,
            title: 'Erro ao salvar o perfil',
            description: 'Ao alterar o telefone no perfil aparece a mensagem "erro inesperado".',
            status: 'in_progress',
            category: 'technical',
            priority: 'medium',
            triageStatus: 'done',
            customerId,
            assigneeId: agentId,
            createdAt: secondsAgo(5),
          },
          {
            id: TICKET_SENHA,
            title: 'Dúvida sobre troca de senha',
            description: 'Qual o tamanho mínimo de senha que o sistema aceita?',
            status: 'resolved',
            category: 'account',
            priority: 'low',
            triageStatus: 'done',
            customerId,
            assigneeId: agentId,
            createdAt: secondsAgo(4),
          },
        ],
      })

      await tx.reply.createMany({
        skipDuplicates: true,
        data: [
          {
            id: REPLY_PERFIL,
            ticketId: TICKET_PERFIL,
            authorId: agentId,
            body: 'Oi, Carlos! Já estamos olhando o problema.',
            createdAt: secondsAgo(3),
          },
          {
            id: REPLY_SENHA,
            ticketId: TICKET_SENHA,
            authorId: agentId,
            body: 'A senha precisa ter pelo menos 8 caracteres.',
            createdAt: secondsAgo(2),
          },
          { id: REPLY_OBRIGADO, ticketId: TICKET_SENHA, authorId: customerId, body: 'Obrigado!', createdAt: secondsAgo(1) },
        ],
      })
    },
    { timeout: 20_000 },
  )

  console.log(`seed ok: ${emails.join(', ')}`)
}

main()
  .catch((err) => {
    console.error(err)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
