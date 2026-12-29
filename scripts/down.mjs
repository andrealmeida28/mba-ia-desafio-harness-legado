// Derruba só o que a subida desta cópia iniciou. Com --dados, apaga também banco e anexos.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import * as inst from './instancia.mjs'

const { ErroAmbiente, raiz } = inst

function conferirPastas() {
  const topo = (() => {
    try {
      return fs.realpathSync(
        execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: raiz, env: inst.ambienteBase(), encoding: 'utf8', stdio: 'pipe' }).trim(),
      )
    } catch {
      return null
    }
  })()
  const doBalcao = ['docker-compose.yml', 'api/prisma/schema.prisma', 'web/src/main.tsx'].every((f) => fs.existsSync(path.join(raiz, f)))
  if (topo !== raiz || !doBalcao) throw new ErroAmbiente(`${raiz} não é a raiz de uma cópia do Balcão. Nada foi apagado.`)

  for (const caminho of [inst.pasta, inst.pastaAnexos, inst.pastaLogs]) {
    const info = fs.lstatSync(caminho, { throwIfNoEntry: false })
    if (info && (!info.isDirectory() || fs.realpathSync(caminho) !== caminho)) {
      throw new ErroAmbiente(`${caminho} não é uma pasta de verdade desta cópia (é um link?). Nada foi apagado.`)
    }
  }
}

let interrupcao

function interromper() {
  if (interrupcao) return
  console.error('\nInterrompido. Esperando a operação em andamento terminar...')
  interrupcao = inst.interromperComandos()
}

async function derrubar() {
  const args = process.argv.slice(2)
  const apagarDados = args.includes('--dados')
  const estranhos = args.filter((a) => a !== '--dados')
  if (estranhos.length) throw new ErroAmbiente(`Opção desconhecida: ${estranhos.join(' ')}. A única opção é --dados.`)

  if (apagarDados) conferirPastas()
  inst.obterLock()
  for (const sinal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sinal, interromper)
  console.log(`Derrubando o Balcão (${inst.id})`)

  const { situacao, estado } = inst.lerEstado()
  const valido = situacao === 'valido'
  const pendencias = []

  if (valido) {
    pendencias.push(...(await inst.encerrarProcessos(estado)))
  } else {
    console.log(`- estado ${situacao}: não sei quais processos a subida iniciou; vou só procurar pela marca desta cópia`)
    if (estado) console.log(`  O estado é da cópia ${estado.id}, em ${estado.caminho}. Nada dela será tocado.`)
  }
  const soltos = inst.naoRegistrados(valido ? estado : undefined)
  if (soltos.length) pendencias.push(`Processos com a marca desta cópia que o estado não explica:\n${inst.descreverProcessos(soltos)}`)
  if (!pendencias.length) console.log(valido ? '- API, worker e front encerrados' : '- nenhum processo com a marca desta cópia')

  if (apagarDados && pendencias.length) {
    throw new ErroAmbiente(`Derrubada incompleta; nenhum dado foi apagado.\n${pendencias.join('\n')}`)
  }

  const { containers, volume } = await inst.recursosDocker()
  if (apagarDados && !valido && !volume) {
    throw new ErroAmbiente('Sem estado válido e sem um volume identificado, não há como confirmar de quem são os dados. Nada foi apagado.')
  }
  if (containers.length || (apagarDados && volume)) {
    await inst.compose('down', ...(apagarDados ? ['--volumes'] : []))
  }
  const depois = await inst.recursosDocker()
  if (depois.containers.length || (apagarDados && depois.volume)) {
    throw new ErroAmbiente('O Docker ainda mostra recursos desta cópia. Os anexos não foram apagados.')
  }
  console.log('- banco encerrado')

  if (apagarDados) {
    conferirPastas() // de novo, imediatamente antes de apagar
    for (const caminho of [inst.pastaAnexos, inst.pastaLogs]) fs.rmSync(caminho, { recursive: true, force: true })
    for (const nome of ['instance.json', 'instance.json.descartado']) fs.rmSync(path.join(inst.pasta, nome), { force: true })
    console.log('- banco, anexos, logs e portas gravadas apagados')
  }

  if (pendencias.length) throw new ErroAmbiente(`Derrubada incompleta.\n${pendencias.join('\n')}`)
  console.log(apagarDados ? 'Cópia derrubada e dados apagados.' : 'Cópia derrubada. Banco e anexos foram mantidos.')
}

derrubar().catch(async (err) => {
  if (!interrupcao) return inst.reportarErro(err)
  try {
    for (const p of await interrupcao) console.error(p)
    console.error('Derrubada interrompida antes do fim. Rode `npm run down` de novo.')
  } catch (falha) {
    inst.reportarErro(falha)
  }
  process.exitCode = 130
})
