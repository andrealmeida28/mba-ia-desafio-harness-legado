import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { after, before, test } from 'node:test'
import * as t from './apoio.mjs'

const { base, raiz } = t.criarRepositorio('Cópia de Processos')
let c

before(async () => {
  c = await t.subir(raiz)
})
after(() => t.limpar(base, raiz))

async function ate(condicao, ms = 40_000) {
  const limite = Date.now() + ms
  while (!condicao()) {
    if (Date.now() > limite) throw new Error('condição não atingida')
    await t.esperar(20)
  }
}

test('subir de novo não duplica processos', async () => {
  const antes = t.processosDe(c.id)
  const de_novo = await t.subir(raiz)
  const depois = t.processosDe(c.id)
  assert.equal(depois.length, 3)
  assert.ok(antes.every((p) => !depois.includes(p)))
  assert.deepEqual([de_novo.api, de_novo.web, de_novo.banco], [c.api, c.web, c.banco])
})

test('duas subidas simultâneas da mesma cópia: uma vence, a outra é recusada', async () => {
  const rs = await Promise.all([1, 2].map(() => t.rodar(raiz, 'up.mjs').fim))
  assert.deepEqual(rs.map((r) => r.codigo).sort(), [0, 1])
  assert.match(rs.find((r) => r.codigo === 1).saida, /em andamento nesta cópia/)
  assert.equal(t.processosDe(c.id).length, 3)
})

test('derrubar durante a subida é recusado', async () => {
  const { fim } = t.rodar(raiz, 'up.mjs')
  await t.esperar(1000)
  assert.match((await t.derrubar(raiz)).saida, /em andamento nesta cópia/)
  assert.equal((await fim).codigo, 0)
})

test('kill -9 no meio da subida não deixa lock nem processos duplicados', async () => {
  const antigos = Object.values(t.lerEstado(raiz).processos).map((p) => p.token)
  const { filho, fim } = t.rodar(raiz, 'up.mjs')
  await ate(() => {
    const p = t.lerEstado(raiz).processos
    return p.web?.pid && !antigos.includes(p.web.token)
  })
  filho.kill('SIGKILL')
  assert.equal((await fim).sinal, 'SIGKILL')
  assert.ok(t.processosDe(c.id).length > 0, 'deveriam ter sobrado processos')
  await t.subir(raiz)
  assert.equal(t.processosDe(c.id).length, 3)
})

test('Ctrl+C no meio da subida encerra o que ela iniciou', async () => {
  const antigos = Object.values(t.lerEstado(raiz).processos).map((p) => p.token)
  const { filho, fim } = t.rodar(raiz, 'up.mjs')
  await ate(() => {
    const p = t.lerEstado(raiz).processos
    return p.api?.pid && !antigos.includes(p.api.token)
  })
  filho.kill('SIGINT')
  assert.equal((await fim).codigo, 130)
  assert.deepEqual(t.processosDe(c.id), [])
  await t.subir(raiz)
})

test('queda entre iniciar o processo e gravar o PID: o token basta', async () => {
  const e = t.lerEstado(raiz)
  delete e.processos.worker.pid
  delete e.processos.worker.inicio
  t.gravarEstado(raiz, e)
  assert.equal((await t.derrubar(raiz)).codigo, 0)
  assert.deepEqual(t.processosDe(c.id), [])
})

test('PID reutilizado por outro programa não é encerrado', async () => {
  await t.subir(raiz)
  const alheio = spawn('sleep', ['120'], { detached: true, stdio: 'ignore' })
  try {
    const e = t.lerEstado(raiz)
    const real = e.processos.api.pid
    e.processos.api.pid = alheio.pid
    t.gravarEstado(raiz, e)
    const r = await t.derrubar(raiz)
    assert.ok(t.estaVivo(alheio.pid))
    assert.ok(!t.estaVivo(real) || r.codigo === 1, 'a API verdadeira não pode ser esquecida em silêncio')
    if (t.estaVivo(real)) process.kill(-real, 'SIGTERM')
  } finally {
    alheio.kill()
  }
})

test('registro que não confere com o processo vivo: não encerra nem sobe um segundo', async () => {
  await t.subir(raiz)
  const certo = t.lerEstado(raiz)
  const { pid } = certo.processos.worker
  const errado = structuredClone(certo)
  errado.processos.worker.inicio = 'outro momento'
  t.gravarEstado(raiz, errado)
  const up = await t.rodar(raiz, 'up.mjs').fim
  assert.equal(up.codigo, 1)
  assert.match(up.saida, /não confere com o PID e o horário/)
  assert.deepEqual(t.processosDe(c.id), [pid], 'só o worker antigo continua')

  t.gravarEstado(raiz, { ...certo, processos: { worker: certo.processos.worker } })
  assert.equal((await t.derrubar(raiz)).codigo, 0)
  assert.deepEqual(t.processosDe(c.id), [])
})
