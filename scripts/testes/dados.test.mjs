import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, test } from 'node:test'
import * as t from './apoio.mjs'

const { base, raiz } = t.criarRepositorio('copia-dados')
let c

before(async () => {
  c = await t.subir(raiz)
})
after(() => t.limpar(base, raiz))

const seed = () =>
  execFileSync(process.execPath, ['--import', 'tsx', 'prisma/seed.ts'], {
    cwd: path.join(raiz, 'api'),
    env: { ...process.env, DATABASE_URL: c.banco },
    encoding: 'utf8',
    stdio: 'pipe',
  })
const contagens = () => ['User', 'Ticket', 'Reply'].map((x) => t.sql(c.id, `SELECT count(*) FROM "${x}"`)).join('/')

test('a seed não duplica nem altera o que já existe', async () => {
  assert.equal(contagens(), '3/3/3')
  t.sql(c.id, `UPDATE "User" SET name = 'Outro nome', "passwordHash" = 'x' WHERE email = 'cliente@balcao.dev'`)
  t.sql(c.id, `UPDATE "Ticket" SET title = 'Editado', status = 'resolved' WHERE title LIKE 'Erro ao salvar%'`)
  const foto = () => t.sql(c.id, `SELECT md5(string_agg(x, '|' ORDER BY x)) FROM (SELECT u::text x FROM "User" u UNION ALL SELECT k::text FROM "Ticket" k UNION ALL SELECT r::text FROM "Reply" r) s`)
  const triados = () => t.sql(c.id, `SELECT count(*) FROM "Ticket" WHERE "triageStatus" = 'pending'`)
  for (let i = 0; i < 30 && triados() !== '0'; i++) await t.esperar(500)
  const antes = foto()
  await t.subir(raiz)
  assert.equal(foto(), antes)
})

test('a seed repõe só o que falta', () => {
  t.sql(c.id, `DELETE FROM "Reply" WHERE body = 'Obrigado!'`)
  seed()
  assert.equal(contagens(), '3/3/3')
  assert.equal(t.sql(c.id, `SELECT name FROM "User" WHERE email = 'cliente@balcao.dev'`), 'Outro nome')
})

test('seed interrompida não deixa o banco pela metade', () => {
  t.sql(c.id, 'TRUNCATE "Reply", "Attachment", "Ticket", "User"')
  t.sql(c.id, `CREATE FUNCTION falha() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'interrompida'; END $$`)
  t.sql(c.id, 'CREATE TRIGGER falha BEFORE INSERT ON "Reply" FOR EACH ROW EXECUTE FUNCTION falha()')
  assert.throws(seed)
  assert.equal(contagens(), '0/0/0')
  t.sql(c.id, 'DROP TRIGGER falha ON "Reply"')
  seed()
  assert.equal(contagens(), '3/3/3')
  assert.equal(t.sql(c.id, `SELECT string_agg(body, '>' ORDER BY "createdAt") FROM "Reply" WHERE body LIKE 'A senha%' OR body = 'Obrigado!'`), 'A senha precisa ter pelo menos 8 caracteres.>Obrigado!')
})

test('banco saudável que não responde pelo host é recriado sem perder dados', async () => {
  // um docker falso informa a porta errada só na primeira consulta
  const bin = path.join(base, 'bin')
  fs.mkdirSync(bin)
  const real = execFileSync('sh', ['-c', 'command -v docker'], { encoding: 'utf8' }).trim()
  fs.writeFileSync(
    path.join(bin, 'docker'),
    `#!/bin/sh\ncase "$*" in *" port db 5432") if [ ! -e "${bin}/usado" ]; then touch "${bin}/usado"; echo 127.0.0.1:1; exit 0; fi;; esac\nexec "${real}" "$@"\n`,
    { mode: 0o755 },
  )
  t.sql(c.id, `UPDATE "User" SET name = 'Preservado' WHERE email = 'admin@balcao.dev'`)
  c = await t.subir(raiz, { PATH: `${bin}:${process.env.PATH}` })
  assert.match(c.saida, /recriando o container/)
  assert.equal(t.sql(c.id, `SELECT name FROM "User" WHERE email = 'admin@balcao.dev'`), 'Preservado')
})

test('a migration só é repetida no P1001, e com limite', async () => {
  // um prisma falso que falha no migrate as primeiras `falhas` vezes e conta as chamadas
  const prisma = path.join(raiz, 'api/node_modules/prisma/build/index.js')
  const contador = path.join(base, 'migrations')
  fs.renameSync(prisma, prisma.replace('index.js', 'real.js'))
  const simular = async (falhas, mensagem) => {
    fs.writeFileSync(contador, '')
    fs.writeFileSync(
      prisma,
      `const fs = require('fs')
       if (process.argv[2] === 'migrate') {
         fs.appendFileSync(${JSON.stringify(contador)}, 'x')
         if (fs.readFileSync(${JSON.stringify(contador)}).length <= ${falhas}) { console.error(${JSON.stringify(mensagem)}); process.exit(1) }
       }
       require('./real.js')`,
    )
    const r = await t.rodar(raiz, 'up.mjs').fim
    return { ...r, chamadas: fs.readFileSync(contador, 'utf8').length }
  }
  try {
    const persistente = await simular(99, "Error: P1001: Can't reach database server")
    assert.deepEqual([persistente.codigo, persistente.chamadas], [1, 5])
    assert.match(persistente.saida, /Error: P1001/)

    const outro = await simular(99, 'Error: P3018\nA migration failed to apply: texto citando P1001')
    assert.deepEqual([outro.codigo, outro.chamadas], [1, 1])

    const passageiro = await simular(2, "Error: P1001: Can't reach database server")
    assert.deepEqual([passageiro.codigo, passageiro.chamadas], [0, 3])
  } finally {
    fs.renameSync(prisma.replace('index.js', 'real.js'), prisma)
  }
})

test('--dados recusa pasta de anexos trocada por link', async () => {
  const fora = path.join(base, 'fora')
  fs.mkdirSync(fora)
  fs.writeFileSync(path.join(fora, 'importante.txt'), 'x')
  fs.renameSync(c.anexos, `${c.anexos}-real`)
  fs.symlinkSync(fora, c.anexos)
  const r = await t.derrubar(raiz, '--dados')
  assert.equal(r.codigo, 1)
  assert.match(r.saida, /não é uma pasta de verdade/)
  assert.ok(fs.existsSync(path.join(fora, 'importante.txt')))
  assert.notEqual(t.volumes(c.id), '')
  assert.equal(t.processosDe(c.id).length, 3)
  fs.unlinkSync(c.anexos)
  fs.renameSync(`${c.anexos}-real`, c.anexos)
})

test('opção desconhecida não derruba nada', async () => {
  const r = await t.derrubar(raiz, '--dado')
  assert.equal(r.codigo, 1)
  assert.equal(t.processosDe(c.id).length, 3)
})

test('volume sem a identidade desta cópia é recusado', async () => {
  assert.equal((await t.derrubar(raiz, '--dados')).codigo, 0)
  const volume = `balcao-${c.id}_pgdata`
  execFileSync('docker', ['volume', 'create', '--label', `com.docker.compose.project=balcao-${c.id}`, '--label', 'balcao.caminho=/outro/lugar', volume])
  try {
    const up = await t.rodar(raiz, 'up.mjs').fim
    assert.match(up.saida, /não está identificado como desta cópia/)
    const down = await t.derrubar(raiz, '--dados')
    assert.match(down.saida, /não está identificado como desta cópia/)
    assert.equal(t.volumes(c.id), volume)
  } finally {
    execFileSync('docker', ['volume', 'rm', volume])
  }
})
