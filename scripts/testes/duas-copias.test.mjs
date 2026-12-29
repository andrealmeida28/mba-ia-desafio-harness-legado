import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { promisify } from 'node:util'
import * as t from './apoio.mjs'

const executar = promisify(execFile)
const { base, raiz: raizA } = t.criarRepositorio('copia-a')
const raizB = path.join(base, 'copia-b')
let a
let b

before(async () => {
  t.git(raizA, 'worktree', 'add', '-q', '../copia-b')
  ;[a, b] = await Promise.all([t.subir(raizA), t.subir(raizB)])
})
after(() => t.limpar(base, raizB, raizA))

async function abrirChamado(copia, titulo) {
  const token = await t.entrar(copia.api)
  const { corpo } = await t.http(`${copia.api}/api/tickets`, { token, json: { title: titulo, description: 'Paguei duas vezes a mesma fatura.' } })
  return { token, id: corpo.id }
}

async function triado(copia, { token, id }) {
  for (let i = 0; i < 30; i++) {
    const { corpo } = await t.http(`${copia.api}/api/tickets/${id}`, { token })
    if (corpo.triageStatus !== 'pending') return corpo
    await t.esperar(500)
  }
  throw new Error('chamado não triado em 15s')
}

test('endereços, banco e anexos são diferentes', () => {
  for (const campo of ['id', 'web', 'api', 'banco', 'anexos']) assert.notEqual(a[campo], b[campo], campo)
})

test('cada front conversa com a API da sua cópia', async () => {
  for (const [eu, outra] of [[a, b], [b, a]]) {
    const cliente = await (await fetch(`${eu.web}/src/api/client.ts`)).text()
    assert.ok(cliente.includes('/src/config/env.ts'))
    const config = await (await fetch(`${eu.web}/src/config/env.ts`)).text()
    assert.ok(config.includes(eu.api) && !config.includes(outra.api))
    const pre = await fetch(`${eu.api}/api/auth/login`, { method: 'OPTIONS', headers: { Origin: eu.web, 'Access-Control-Request-Method': 'POST' } })
    assert.equal(pre.headers.get('access-control-allow-origin'), eu.web)
  }
})

test('chamado, triagem e anexo ficam na própria cópia', async () => {
  const titulo = 'Fatura em dobro, urgente'
  const chamado = await abrirChamado(a, titulo)
  const pronto = await triado(a, chamado)
  assert.deepEqual([pronto.category, pronto.priority], ['billing', 'urgent'])

  const lista = await t.http(`${b.api}/api/tickets`, { token: await t.entrar(b.api) })
  assert.ok(!lista.corpo.items.some((x) => x.title === titulo))

  const form = new FormData()
  form.append('file', new Blob(['nota'], { type: 'text/plain' }), 'nota.txt')
  const anexo = await t.http(`${a.api}/api/tickets/${chamado.id}/attachments`, { token: chamado.token, form })
  assert.equal(anexo.status, 201)
  assert.ok(fs.existsSync(path.join(a.anexos, anexo.corpo.storedName)))
  assert.ok(!fs.existsSync(path.join(b.anexos, anexo.corpo.storedName)))
})

test('o token de uma cópia só vale nela', async () => {
  // rotas que não consultam o usuário no banco: a recusa só pode vir da assinatura
  const usar = async (copia, token) => {
    const { status, corpo } = await t.http(`${copia.api}/api/stats`, { token })
    return status === 200 ? 'aceito' : `${status} ${corpo.error} ${corpo.message}`
  }
  const tokenA = await t.entrar(a.api, 'admin@balcao.dev', 'Admin@123')
  const tokenB = await t.entrar(b.api, 'admin@balcao.dev', 'Admin@123')
  assert.equal(await usar(a, tokenA), 'aceito')
  assert.equal(await usar(b, tokenA), '401 unauthorized Token inválido')
  assert.equal(await usar(b, tokenB), 'aceito')
  assert.equal(await usar(a, tokenB), '401 unauthorized Token inválido')

  assert.notEqual(t.lerEstado(raizA).segredoJwt, t.lerEstado(raizB).segredoJwt)
  assert.equal(fs.statSync(t.arquivoEstado(raizA)).mode & 0o077, 0, 'só o dono lê o segredo')
})

test('cada worker só tria o próprio banco', async () => {
  const workerA = t.lerEstado(raizA).processos.worker.pid
  process.kill(workerA, 'SIGSTOP')
  try {
    const emA = await abrirChamado(a, 'Parado na copia A')
    await triado(b, await abrirChamado(b, 'Triado na copia B'))
    await t.esperar(3000)
    assert.equal((await t.http(`${a.api}/api/tickets/${emA.id}`, { token: emA.token })).corpo.triageStatus, 'pending')
  } finally {
    process.kill(workerA, 'SIGCONT')
  }
})

test('a suíte caixa-preta passa nas duas ao mesmo tempo', async () => {
  const pasta = path.join(raizA, 'blackbox')
  await executar('npm', ['ci', '--no-audit', '--no-fund'], { cwd: pasta })
  const saidas = await Promise.all(
    [a, b].map((c) => executar('npm', ['test'], { cwd: pasta, env: { ...process.env, API_URL: c.api, NO_COLOR: '1' } })),
  )
  for (const [i, { stdout }] of saidas.entries()) {
    assert.match(stdout, /Tests\s+51 passed \(51\)/)
    console.log(`caixa-preta ${[a, b][i].api}: ${stdout.match(/Tests\s+.*/)[0]}`)
  }
})

test('derrubar B não afeta A, e B volta com os dados', async () => {
  const antes = t.processosDe(a.id)
  const marcado = await abrirChamado(b, 'Continua depois de derrubar')
  const arquivo = path.join(b.anexos, 'guardado.txt')
  fs.writeFileSync(arquivo, 'x')

  assert.equal((await t.derrubar(raizB)).codigo, 0)
  assert.deepEqual(t.processosDe(b.id), [])
  assert.deepEqual(t.processosDe(a.id), antes)
  assert.equal((await t.http(`${a.api}/api/health`)).status, 200)
  assert.equal((await t.derrubar(raizB)).codigo, 0, 'derrubar de novo não falha')

  b = await t.subir(raizB)
  // o token emitido antes de derrubar continua valendo: o segredo foi preservado
  assert.equal((await t.http(`${b.api}/api/tickets/${marcado.id}`, { token: marcado.token })).status, 200)
  assert.ok(fs.existsSync(arquivo))
})

test('--dados apaga só os dados da própria cópia', async () => {
  const total = t.sql(a.id, 'SELECT count(*) FROM "Ticket"')
  const anexos = fs.readdirSync(a.anexos).length
  assert.ok(anexos > 0)
  const segredo = t.lerEstado(raizB).segredoJwt
  const token = await t.entrar(b.api)
  assert.equal((await t.derrubar(raizB, '--dados')).codigo, 0)
  assert.equal(t.volumes(b.id), '')
  assert.ok(!fs.existsSync(b.anexos))
  assert.equal(t.sql(a.id, 'SELECT count(*) FROM "Ticket"'), total)
  assert.equal(fs.readdirSync(a.anexos).length, anexos)

  b = await t.subir(raizB)
  assert.equal(t.sql(b.id, 'SELECT count(*) FROM "Ticket"'), '3')
  // instância recriada: segredo novo, e o token dos usuários apagados não vale mais
  assert.notEqual(t.lerEstado(raizB).segredoJwt, segredo)
  assert.equal((await t.http(`${b.api}/api/tickets`, { token })).status, 401)
})

test('o repositório continua limpo', () => {
  assert.equal(t.git(raizA, 'status', '--porcelain'), '')
  assert.equal(t.git(raizB, 'status', '--porcelain'), '')
})
