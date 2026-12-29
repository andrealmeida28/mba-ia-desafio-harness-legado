// Roda todas as verificações e termina com uma linha por violação: "<regra> <arquivo>".
// Uso: node scripts/gates.mjs [tipos] [lint] [testes] [camadas] [uso]   (sem nada, roda todas)
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const raiz = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const PROJETOS = ['api', 'web']
const violacoes = new Map() // linha da lista final -> detalhes

function acusar(regra, arquivo, detalhe = '', extra = '') {
  const linha = [regra, arquivo, extra].filter(Boolean).join(' ')
  violacoes.set(linha, [...(violacoes.get(linha) ?? []), detalhe].filter(Boolean))
}

const relativo = (arquivo, base = raiz) => path.relative(raiz, path.resolve(base, arquivo)).split(path.sep).join('/')

function rodar(comando, args, cwd = raiz) {
  return new Promise((resolve, reject) => {
    const filho = spawn(comando, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    let saida = ''
    let erros = ''
    filho.stdout.on('data', (d) => (saida += d))
    filho.stderr.on('data', (d) => (erros += d))
    filho.on('error', reject)
    filho.on('close', (codigo) => resolve({ codigo, saida, erros }))
  })
}

const ferramenta = (nome, args) => rodar(path.join(raiz, 'node_modules', '.bin', nome), args)

/** Falha que a ferramenta não explicou: vira violação, nunca aprovação. */
const semExplicacao = ({ codigo, saida, erros }) => new Error(`saiu com código ${codigo}.\n${(erros + saida).trim().slice(0, 800)}`)

function lerJson(texto, resultado) {
  try {
    return JSON.parse(texto)
  } catch {
    throw semExplicacao(resultado)
  }
}

async function tipos(projeto) {
  const r = await ferramenta('tsc', ['--noEmit', '--pretty', 'false', '-p', path.join(projeto, 'tsconfig.json')])
  const erros = [...r.saida.matchAll(/^(\S.*?)\((\d+),\d+\): error (.*)$/gm)]
  for (const [, arquivo, linha, texto] of erros) acusar('G1', relativo(arquivo), `linha ${linha}: ${texto}`)
  if (r.codigo !== 0 && !erros.length) throw semExplicacao(r)
}

async function lint() {
  const r = await ferramenta('eslint', [...PROJETOS, '--format', 'json', '--max-warnings', '0'])
  const arquivos = lerJson(r.saida, r)
  for (const { filePath, messages } of arquivos) {
    for (const m of messages) {
      const regra = m.message.match(/^(G\d+): /)?.[1] ?? 'G2'
      acusar(regra, relativo(filePath), `linha ${m.line ?? 1}: ${m.message}`)
    }
  }
  if (!arquivos.length || (r.codigo !== 0 && !arquivos.some((a) => a.messages.length))) throw semExplicacao(r)
}

async function testes() {
  // o relatório vai para fora do repositório: por padrão o Vitest criaria api/.vitest/
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'balcao-gates-'))
  try {
    const relatorio = path.join(pasta, 'testes.json')
    const api = path.join(raiz, 'api')
    // o reporter padrão entra porque só ele conta de qual teste veio um erro não tratado
    const args = ['run', '--reporter=json', '--reporter=default', `--outputFile.json=${relatorio}`, '--allowOnly=false']
    const r = await rodar(path.join(api, 'node_modules', '.bin', 'vitest'), args, api)
    if (!fs.existsSync(relatorio)) throw semExplicacao(r)
    const { testResults, numPassedTests } = lerJson(fs.readFileSync(relatorio, 'utf8'), r)
    let explicadas = 0
    for (const t of testResults.filter((x) => x.status !== 'passed')) {
      const casos = t.assertionResults.filter((c) => c.status === 'failed').map((c) => c.fullName)
      acusar('G3', relativo(t.name), casos.join('; ') || t.message)
      explicadas++
    }
    // erro fora de um teste (ex.: promise rejeitada sem await): o JSON não traz
    const semCores = (r.erros + r.saida).replace(/\x1b\[[0-9;]*m/g, '')
    for (const [, arquivo] of semCores.matchAll(/This error originated in "(.+?)" test file/g)) {
      acusar('G3', relativo(arquivo, api), 'erro não tratado durante os testes')
      explicadas++
    }
    if (!numPassedTests && !explicadas) throw new Error('nenhum teste rodou.')
    if (r.codigo !== 0 && !explicadas) throw semExplicacao(r)
  } finally {
    fs.rmSync(pasta, { recursive: true, force: true })
  }
}

async function camadas() {
  const r = await ferramenta('depcruise', ['--config', '.dependency-cruiser.cjs', '--output-type', 'json', ...PROJETOS])
  const { summary } = lerJson(r.saida, r)
  for (const { rule, from, to, cycle } of summary.violations) {
    acusar(rule.name, from, `importa ${to}`)
    for (const { name } of cycle ?? []) acusar(rule.name, name, 'faz parte do ciclo')
  }
  if (!summary.totalCruised || (r.codigo !== 0 && !summary.violations.length)) throw semExplicacao(r)
}

async function uso(projeto) {
  const r = await ferramenta('knip', ['--directory', projeto, '--reporter', 'json', '--no-progress'])
  const { issues } = lerJson(r.saida, r)
  for (const { file, ...tipos } of issues) {
    for (const [tipo, itens] of Object.entries(tipos)) {
      if (!Array.isArray(itens)) continue
      for (const item of itens) {
        const nome = item.name ?? ''
        acusar('G10', `${projeto}/${file}`, `${tipo}: ${nome}`, /dependencies/i.test(tipo) ? nome : '')
      }
    }
  }
  if (r.codigo !== 0 && !issues.length) throw semExplicacao(r)
}

const VERIFICACOES = {
  tipos: { regras: 'G1', rodar: () => Promise.all(PROJETOS.map(tipos)) },
  lint: { regras: 'G2, G5, G6, G11', rodar: lint },
  testes: { regras: 'G3', rodar: testes },
  camadas: { regras: 'G4, G6, G7, G8, G9, G12', rodar: camadas },
  uso: { regras: 'G10', rodar: () => Promise.all(PROJETOS.map(uso)) },
}

const pedidas = process.argv.slice(2)
const desconhecidas = pedidas.filter((p) => !Object.hasOwn(VERIFICACOES, p))
if (desconhecidas.length) {
  console.error(`Verificação desconhecida: ${desconhecidas.join(', ')}. Use: ${Object.keys(VERIFICACOES).join(', ')}.`)
  process.exit(2)
}

const quebradas = []
await Promise.all(
  (pedidas.length ? pedidas : Object.keys(VERIFICACOES)).map(async (nome) => {
    const { regras, rodar: verificar } = VERIFICACOES[nome]
    try {
      await verificar()
      console.log(`- ${nome} (${regras}): terminou`)
    } catch (err) {
      const dica = err.code === 'ENOENT' ? ' Dependências ausentes: rode `npm run up`.' : ''
      quebradas.push(`${regras} a verificação "${nome}" não funcionou: ${err.message}${dica}`)
      console.log(`- ${nome} (${regras}): NÃO FUNCIONOU`)
    }
  }),
)

if (violacoes.size) {
  const linhas = [...violacoes].sort(([a], [b]) => a.localeCompare(b, 'pt', { numeric: true }))
  console.log('\nDetalhes:')
  for (const [linha, detalhes] of linhas) for (const d of new Set(detalhes)) console.log(`  ${linha}: ${d.split('\n')[0]}`)
  console.log(`\nViolações (${linhas.length}):`)
  for (const [linha] of linhas) console.log(linha)
}
for (const q of quebradas) console.log(`\n${q}`)
if (violacoes.size || quebradas.length) process.exitCode = 1
else console.log('\nGates passaram.')
