import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { after, before, test } from 'node:test'
import * as t from './apoio.mjs'

const { base, raiz } = t.criarRepositorio('copia-c')
const outra = path.join(base, 'vizinha')
let c

before(async () => {
  t.git(raiz, 'worktree', 'add', '-q', '../vizinha')
  c = await t.subir(raiz)
})
after(() => t.limpar(base, outra, raiz))

test('porta tomada por outro programa: a cópia muda de porta e não o encerra', async () => {
  await t.subir(raiz)
  await t.derrubar(raiz)
  const porta = t.lerEstado(raiz).portas.api
  const intruso = http.createServer((_q, r) => r.end('{"status":"ok","db":"ok"}')).listen(porta)
  try {
    const nova = await t.subir(raiz)
    assert.notEqual(nova.api, `http://localhost:${porta}`)
    assert.equal(await (await fetch(`http://localhost:${porta}`)).text(), '{"status":"ok","db":"ok"}')
  } finally {
    await new Promise((resolve) => intruso.close(resolve).closeAllConnections())
  }
})

test('duas cópias disputando o mesmo par de portas sobem ao mesmo tempo', async () => {
  await t.subir(outra)
  await Promise.all([t.derrubar(raiz), t.derrubar(outra)])
  const { portas } = t.lerEstado(raiz)
  t.gravarEstado(outra, { ...t.lerEstado(outra), portas })
  const [x, y] = await Promise.all([t.subir(raiz), t.subir(outra)])
  assert.notEqual(x.api, y.api)
  assert.notEqual(x.web, y.web)
  for (const k of [x, y]) assert.equal(t.processosDe(k.id).length, 3)
  await t.derrubar(outra)
})

for (const [nome, estragar] of [
  ['ausente', () => fs.rmSync(t.arquivoEstado(raiz))],
  ['corrompido', () => fs.writeFileSync(t.arquivoEstado(raiz), '{"versao":1,')],
]) {
  test(`estado ${nome}: lista os processos, não encerra e não promete`, async () => {
    const guardado = fs.readFileSync(t.arquivoEstado(raiz))
    const vivos = t.processosDe(c.id)
    assert.equal(vivos.length, 3)
    estragar()

    const down = await t.derrubar(raiz)
    assert.equal(down.codigo, 1)
    assert.match(down.saida, /Derrubada incompleta/)
    for (const pid of vivos) assert.ok(down.saida.includes(`PID ${pid}`))
    assert.deepEqual(t.processosDe(c.id), vivos)

    const dados = await t.derrubar(raiz, '--dados')
    assert.match(dados.saida, /nenhum dado foi apagado/)
    assert.notEqual(t.volumes(c.id), '')

    const up = await t.rodar(raiz, 'up.mjs').fim
    assert.equal(up.codigo, 1)
    assert.match(up.saida, /segundo worker/)
    assert.deepEqual(t.processosDe(c.id), vivos)

    fs.writeFileSync(t.arquivoEstado(raiz), guardado)
    await t.subir(raiz)
  })
}

test('estado copiado de outra pasta: nada da cópia original é tocado', async () => {
  const vivos = t.processosDe(c.id)
  fs.copyFileSync(t.arquivoEstado(raiz), t.arquivoEstado(outra))
  const down = await t.derrubar(outra)
  assert.equal(down.codigo, 0)
  assert.match(down.saida, /estado outro-caminho/)
  assert.ok(down.saida.includes(raiz))
  assert.deepEqual(t.processosDe(c.id), vivos)
  const y = await t.subir(outra)
  assert.equal(t.processosDe(y.id).length, 3)
  assert.deepEqual(t.processosDe(c.id), vivos)
})
