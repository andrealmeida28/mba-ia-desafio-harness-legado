import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, test } from 'node:test'
import * as t from './apoio.mjs'

const { base, raiz } = t.criarRepositorio('copia-sinais')
let c

before(async () => {
  c = await t.subir(raiz)
})
after(() => t.limpar(base, raiz))

const ps = () =>
  execFileSync('ps', ['-A', '-ww', '-o', 'pid=,ppid=,pgid=,stat=,args='], { encoding: 'utf8' })
    .split('\n')
    .map((l) => l.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/))
    .filter((m) => m && !m[4].startsWith('Z'))
    .map((m) => ({ pid: +m[1], ppid: +m[2], pgid: +m[3], args: m[5] }))

/** Espera aparecer um comando auxiliar iniciado por `pai` e devolve o grupo dele. */
async function auxiliar(pai, padrao) {
  for (const limite = Date.now() + 40_000; Date.now() < limite; ) {
    const p = ps().find((x) => x.ppid === pai && padrao.test(x.args))
    if (p) return p.pgid
    await t.esperar(10)
  }
  throw new Error(`comando auxiliar ${padrao} não apareceu`)
}

const doGrupo = (g) => ps().filter((p) => p.pgid === g)
const citandoACopia = () => ps().filter((p) => p.args.includes(raiz))

/** Executável falso no PATH: roda `corpo` quando os argumentos casam com `padrao`; senão, o verdadeiro. */
function falso(nome, padrao, corpo) {
  const bin = fs.mkdtempSync(path.join(base, 'bin-'))
  const real = execFileSync('sh', ['-c', `command -v ${nome}`], { encoding: 'utf8' }).trim()
  fs.writeFileSync(path.join(bin, nome), `#!/bin/sh\ncase "$*" in ${padrao})\n${corpo}\n;; esac\nexec "${real}" "$@"\n`, { mode: 0o755 })
  return { PATH: `${bin}:${process.env.PATH}` }
}

const reinstalar = () => fs.rmSync(path.join(raiz, 'api/node_modules/.balcao-lock'), { force: true })

for (const [nome, sinal, padrao, preparar] of [
  ['npm ci', 'SIGINT', /^npm ci|npm.* ci /, reinstalar],
  ['docker compose up', 'SIGTERM', /compose .* up /, () => {}],
  ['prisma', 'SIGHUP', /prisma.*index\.js (generate|migrate)/, () => {}],
]) {
  test(`${sinal} durante ${nome} não deixa processo auxiliar`, async () => {
    preparar()
    const { filho, fim } = t.rodar(raiz, 'up.mjs')
    const grupo = await auxiliar(filho.pid, padrao)
    await t.esperar(nome === 'npm ci' ? 700 : 100) // tempo para surgirem descendentes
    filho.kill(sinal)
    const r = await fim
    assert.equal(r.codigo, 130, r.saida)
    assert.deepEqual(doGrupo(grupo), [])
    assert.deepEqual(citandoACopia(), [])
    assert.deepEqual(t.processosDe(c.id), [])
  })
}

test('depois das interrupções, a cópia sobe normalmente', async () => {
  c = await t.subir(raiz)
  assert.equal(t.processosDe(c.id).length, 3)
})

// o auxiliar e um filho dele ignoram o SIGTERM; no segundo caso, para sempre
for (const [nome, duracao] of [
  ['demora a sair', 3],
  ['ignora o SIGTERM', 60],
]) {
  test(`up: o lock só é solto depois do auxiliar que ${nome}`, async () => {
    reinstalar()
    const corpo = `trap '' TERM; (trap '' TERM; sleep ${duracao}) & sleep ${duracao}; wait; exit 1`
    const { filho, fim } = t.rodar(raiz, 'up.mjs', [], falso('npm', 'ci*', corpo))
    const grupo = await auxiliar(filho.pid, /npm ci/)
    await t.esperar(300)
    filho.kill('SIGINT')
    let acabou = false
    fim.then(() => (acabou = true))
    await t.esperar(1000)
    assert.ok(doGrupo(grupo).length > 0 && !acabou)
    assert.match((await t.derrubar(raiz)).saida, /em andamento nesta cópia/)
    assert.equal((await fim).codigo, 130)
    assert.deepEqual(doGrupo(grupo), [])
  })
}

test('down: o lock só é solto depois do auxiliar, e repetir completa a derrubada', async () => {
  await t.subir(raiz)
  const env = falso('docker', '*" down"*', `trap '' TERM; sleep 3; exit 1`)
  const { filho, fim } = t.rodar(raiz, 'down.mjs', [], env)
  const grupo = await auxiliar(filho.pid, /docker compose .* down/)
  await t.esperar(200)
  filho.kill('SIGINT')
  await t.esperar(800)
  assert.ok(doGrupo(grupo).length > 0)
  assert.match((await t.derrubar(raiz)).saida, /em andamento nesta cópia/)
  const r = await fim
  assert.equal(r.codigo, 130)
  assert.match(r.saida, /interrompida antes do fim/)
  assert.deepEqual(doGrupo(grupo), [])
  assert.equal((await t.derrubar(raiz)).codigo, 0)
})

// ------------------------------------------------ identidade antes de cada sinal

/** Líder com a marca da cópia e um filho, no mesmo grupo, que anota os sinais e não sai com SIGTERM. */
async function grupoDeTeste() {
  const inst = await import(path.join(raiz, 'scripts/instancia.mjs'))
  const dir = fs.mkdtempSync(path.join(base, 'grupo-'))
  const registro = path.join(dir, 'sinais')
  const filho = `const fs = require('fs'); process.on('SIGTERM', () => fs.appendFileSync(${JSON.stringify(registro)}, 'TERM ')); fs.writeFileSync(${JSON.stringify(registro)}, ''); setInterval(() => {}, 1000)`
  const alvo = path.join(dir, 'lider.cjs')
  fs.writeFileSync(alvo, `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(filho)}], { stdio: 'ignore' }); setInterval(() => {}, 1000)`)
  const token = 'ab'.repeat(16)
  const lider = spawn(process.execPath, [alvo, 'src/main.ts', `--balcao-instancia=${inst.id}:${token}`], { detached: true, stdio: 'ignore' })
  while (!fs.existsSync(registro)) await t.esperar(20)
  const { pid, inicio } = inst.localizar('api', { token })
  assert.equal(pid, lider.pid)
  t.gravarEstado(raiz, { ...inst.novoEstado(), processos: { api: { token, pid, inicio } } })
  return {
    pid,
    sinais: () => fs.readFileSync(registro, 'utf8').trim(),
    filhoVivo: () => doGrupo(pid).some((p) => p.pid !== pid),
    acabar: () => doGrupo(pid).length && process.kill(-pid, 'SIGKILL'),
  }
}

test('líder some entre a identificação e o SIGTERM: o grupo não recebe sinal', async () => {
  const g = await grupoDeTeste()
  try {
    // o primeiro ps identifica o líder; antes do segundo, a conferência que precede o sinal, ele morre
    const marca = path.join(base, 'primeiro-ps')
    const env = falso('ps', '*', `if [ -e "${marca}" ]; then kill -9 ${g.pid} 2>/dev/null; sleep 0.2; else touch "${marca}"; fi`)
    const r = await t.rodar(raiz, 'down.mjs', [], env).fim
    assert.equal(r.codigo, 1)
    assert.match(r.saida, /não posso comprovar que o grupo ainda é desta cópia/)
    assert.equal(g.sinais(), '')
    assert.ok(g.filhoVivo())
  } finally {
    g.acabar()
  }
})

test('líder some depois do SIGTERM: o grupo não recebe SIGKILL', async () => {
  const g = await grupoDeTeste()
  try {
    const r = await t.derrubar(raiz)
    assert.equal(r.codigo, 1)
    assert.match(r.saida, /não posso comprovar que o grupo ainda é desta cópia/)
    assert.equal(g.sinais(), 'TERM', 'o primeiro sinal foi legítimo')
    assert.ok(g.filhoVivo())
  } finally {
    g.acabar()
  }
})

test('líder já morto antes da derrubada: o grupo não recebe sinal', async () => {
  const g = await grupoDeTeste()
  try {
    process.kill(g.pid, 'SIGKILL')
    await t.esperar(200)
    const r = await t.derrubar(raiz)
    assert.equal(r.codigo, 1)
    assert.match(r.saida, /não posso identificar/)
    assert.equal(g.sinais(), '')
    assert.ok(g.filhoVivo())
  } finally {
    g.acabar()
  }
})
