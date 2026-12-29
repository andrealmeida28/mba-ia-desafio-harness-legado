// Identidade, lock, estado e processos da cópia (worktree) em que este script está.
import { spawn, execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export class ErroAmbiente extends Error {}

export const raiz = fs.realpathSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..'))
export const pasta = path.join(raiz, '.balcao')
export const pastaAnexos = path.join(pasta, 'uploads')
export const pastaLogs = path.join(pasta, 'logs')
const arquivoEstado = path.join(pasta, 'instance.json')

const nomePasta = path
  .basename(raiz)
  .normalize('NFD')
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, '-')
  .replace(/^-+|-+$/g, '')
  .slice(0, 30)
const hash = crypto.createHash('sha256').update(raiz).digest('hex')
export const id = [nomePasta, hash.slice(0, 8)].filter(Boolean).join('-')
export const projeto = `balcao-${id}`
export const semente = parseInt(hash.slice(8, 16), 16)

export const esperar = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// ---------------------------------------------------------------- pasta e lock

function garantirPasta(caminho) {
  fs.mkdirSync(caminho, { recursive: true })
  if (!fs.lstatSync(caminho).isDirectory()) {
    throw new ErroAmbiente(`${caminho} precisa ser uma pasta de verdade, e não um link.`)
  }
}

export function prepararPastas() {
  for (const caminho of [pasta, pastaLogs, pastaAnexos]) garantirPasta(caminho)
}

let lock // referência global: se o objeto for coletado, o lock é solto

// O sistema operacional solta o lock quando o processo morre, inclusive com kill -9.
// Por isso lock.db nunca é apagado: apagar permitiria dois donos ao mesmo tempo.
export function obterLock() {
  garantirPasta(pasta)
  const emitir = process.emitWarning
  process.emitWarning = (aviso, ...resto) => {
    if (!/SQLite/i.test(String(aviso))) emitir.call(process, aviso, ...resto)
  }
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
  lock = new DatabaseSync(path.join(pasta, 'lock.db'))
  try {
    lock.exec('PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE')
  } catch (err) {
    if (!/locked|busy/i.test(err.message)) throw err
    throw new ErroAmbiente('Já existe um `npm run up` ou `npm run down` em andamento nesta cópia. Espere ele terminar.')
  }
}

// ---------------------------------------------------------------------- estado

export function novoEstado() {
  return { versao: 1, id, caminho: raiz, segredoJwt: novoSegredo(), portas: null, processos: {} }
}

/** Um segredo por cópia: o token de uma não vale na outra. Some com --dados, junto com os usuários. */
export const novoSegredo = () => crypto.randomBytes(32).toString('hex')

function formatoValido(e) {
  const portaOk = (p) => Number.isInteger(p) && p > 1023 && p < 65536
  return (
    e?.versao === 1 &&
    typeof e.id === 'string' &&
    typeof e.caminho === 'string' &&
    (e.segredoJwt === undefined || /^[0-9a-f]{64}$/.test(e.segredoJwt)) &&
    (e.portas === null || (portaOk(e.portas?.api) && portaOk(e.portas?.web))) &&
    e.processos !== null &&
    typeof e.processos === 'object' &&
    Object.entries(e.processos).every(
      ([nome, r]) =>
        nome in COMANDOS &&
        /^[0-9a-f]{32}$/.test(r?.token) &&
        (r.pid === undefined || (Number.isInteger(r.pid) && r.pid > 1 && typeof r.inicio === 'string')),
    )
  )
}

/** situacao: valido | ausente | corrompido | outro-caminho */
export function lerEstado() {
  let texto
  try {
    texto = fs.readFileSync(arquivoEstado, 'utf8')
  } catch (err) {
    if (err.code === 'ENOENT') return { situacao: 'ausente' }
    throw err
  }
  let estado
  try {
    estado = JSON.parse(texto)
  } catch {
    return { situacao: 'corrompido' }
  }
  if (!formatoValido(estado)) return { situacao: 'corrompido' }
  if (estado.caminho !== raiz || estado.id !== id) return { situacao: 'outro-caminho', estado }
  return { situacao: 'valido', estado }
}

export function salvarEstado(estado) {
  const temporario = `${arquivoEstado}.tmp`
  fs.writeFileSync(temporario, JSON.stringify(estado, null, 2) + '\n', { mode: 0o600 })
  fs.renameSync(temporario, arquivoEstado)
}

/** Tira do caminho um estado que não serve, sem perder o conteúdo. */
export function arquivarEstado() {
  fs.renameSync(arquivoEstado, `${arquivoEstado}.descartado`)
}

// ------------------------------------------------------------------- processos

// Trecho da linha de comando de cada processo, conferido junto com a marca.
const COMANDOS = {
  api: 'src/main.ts',
  worker: 'src/jobs/triage-worker.ts',
  web: 'vite/bin/vite.js',
}

const marca = (token) => `--balcao-instancia=${id}:${token}`

export function listarProcessos() {
  let saida
  try {
    saida = execFileSync('ps', ['-A', '-ww', '-o', 'pid=,pgid=,stat=,lstart=,args='], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
    })
  } catch (err) {
    throw new ErroAmbiente(`Não foi possível listar os processos com o comando ps: ${err.message}`)
  }
  return saida.split('\n').flatMap((linha) => {
    const m = linha.match(/^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d+)\s+(.*)$/)
    if (!m || m[3].startsWith('Z')) return []
    return [{ pid: Number(m[1]), pgid: Number(m[2]), lstart: m[4], args: m[5].trimEnd() }]
  })
}

/** Momento de início. No Linux, o lstart do ps oscila com ajustes do relógio; o do /proc, não. */
function inicioDe(p) {
  if (process.platform !== 'linux') return p.lstart
  try {
    const boot = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()
    const stat = fs.readFileSync(`/proc/${p.pid}/stat`, 'utf8')
    return `${boot}:${stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]}`
  } catch {
    return null // terminou entre o ps e a leitura
  }
}

const temMarca = (p, nome, token) =>
  p.pid === p.pgid && p.args.endsWith(marca(token)) && p.args.includes(COMANDOS[nome])

/** Procura o processo registrado. Só devolve `vivo` se a identidade inteira conferir. */
export function localizar(nome, registro, lista = listarProcessos()) {
  const { token, pid, inicio } = registro
  if (pid === undefined) {
    // a subida morreu entre iniciar o processo e gravar o PID: o token, gravado antes, basta
    const p = lista.find((x) => temMarca(x, nome, token))
    return p ? { situacao: 'vivo', pid: p.pid, inicio: inicioDe(p) } : { situacao: 'morto' }
  }
  const p = lista.find((x) => x.pid === pid)
  if (p && temMarca(p, nome, token) && inicioDe(p) === inicio) return { situacao: 'vivo', pid, inicio }
  // o token está vivo, mas PID ou horário não batem com o registro: não dá para tratar como morto
  const divergentes = lista.filter((x) => temMarca(x, nome, token))
  if (divergentes.length) return { situacao: 'divergente', divergentes }
  if (p) return { situacao: 'morto' } // PID reutilizado por outro programa
  const orfaos = lista.filter((x) => x.pgid === pid)
  return orfaos.length ? { situacao: 'orfaos', orfaos } : { situacao: 'morto' }
}

/** Processos com a marca desta cópia que o estado não explica. */
export function naoRegistrados(estado, lista = listarProcessos()) {
  const tokens = Object.values(estado?.processos ?? {}).map((r) => r.token)
  return lista.filter((p) => {
    const m = p.args.match(/--balcao-instancia=(\S+):([0-9a-f]{32})$/)
    return m && m[1] === id && !tokens.includes(m[2]) && Object.values(COMANDOS).some((c) => p.args.includes(c))
  })
}

export function descreverProcessos(lista) {
  return [
    ...lista.map((p) => `  PID ${p.pid}: ${p.args}`),
    '  Se reconhecer esses processos, encerre você mesmo:',
    ...[...new Set(lista.map((p) => p.pgid))].map((g) => `    kill -TERM -- -${g}`),
  ].join('\n')
}

function sinalizar(pid, sinal) {
  try {
    process.kill(-pid, sinal)
  } catch (err) {
    // ESRCH: já terminou. EPERM: no macOS, grupo só com zumbis. Quem decide é a conferência seguinte.
    if (err.code !== 'ESRCH' && err.code !== 'EPERM') throw err
  }
}

/** Confere de novo o líder (PID, token e início) e só então sinaliza. Sem essa prova, não envia nada. */
function sinalizarLider(nome, registro, sinal) {
  if (localizar(nome, registro).situacao !== 'vivo') return false
  sinalizar(registro.pid, sinal)
  return true
}

async function esperarGrupo(pid, ms) {
  const limite = Date.now() + ms
  for (;;) {
    const membros = listarProcessos().filter((p) => p.pgid === pid)
    if (!membros.length || Date.now() > limite) return membros
    await esperar(150)
  }
}

/** Encerra os processos registrados e devolve a descrição do que não pôde ser encerrado. */
export async function encerrarProcessos(estado) {
  const pendencias = []
  await Promise.all(
    Object.entries(estado.processos).map(async ([nome, registro]) => {
      let achado = localizar(nome, registro)
      if (achado.situacao === 'divergente') {
        await esperar(500) // pode ser só um processo terminando durante a leitura
        achado = localizar(nome, registro)
      }
      if (achado.situacao === 'divergente') {
        pendencias.push(`${nome}: o processo no ar não confere com o PID e o horário registrados.\n${descreverProcessos(achado.divergentes)}`)
        return
      }
      if (achado.situacao === 'orfaos') {
        // sem o líder não há como provar a origem; os filhos costumam sair sozinhos
        const restantes = await esperarGrupo(registro.pid, 3000)
        if (restantes.length) {
          pendencias.push(`${nome}: o processo principal morreu e sobraram filhos que não posso identificar.\n${descreverProcessos(restantes)}`)
          return
        }
      }
      if (achado.situacao === 'vivo') {
        const { pid, inicio } = achado
        const lider = { token: registro.token, pid, inicio }
        let comprovado = sinalizarLider(nome, lider, 'SIGTERM')
        let restantes = await esperarGrupo(pid, comprovado ? 6000 : 0)
        if (restantes.length && comprovado) {
          comprovado = sinalizarLider(nome, lider, 'SIGKILL')
          restantes = await esperarGrupo(pid, comprovado ? 3000 : 0)
        }
        if (restantes.length) {
          const motivo = comprovado
            ? 'continua no ar depois do encerramento'
            : 'o processo principal sumiu e não posso comprovar que o grupo ainda é desta cópia; nenhum sinal foi enviado depois disso'
          pendencias.push(`${nome}: ${motivo}.\n${descreverProcessos(restantes)}`)
          return
        }
      }
      delete estado.processos[nome]
    }),
  )
  salvarEstado(estado)
  return pendencias
}

/** Inicia um processo em grupo próprio. O token vai para o disco antes, e o PID logo depois. */
export function iniciarProcesso(estado, nome, { cwd, args, env }) {
  const token = crypto.randomBytes(16).toString('hex')
  estado.processos[nome] = { token }
  salvarEstado(estado)

  const log = fs.openSync(arquivoLog(nome), 'w')
  const filho = spawn(process.execPath, [...args, marca(token)], {
    cwd,
    env,
    detached: true,
    stdio: ['ignore', log, log],
  })
  fs.closeSync(log)
  filho.on('error', () => {}) // aparece como processo ausente na verificação
  filho.unref()

  const p = listarProcessos().find((x) => x.pid === filho.pid)
  const inicio = p && inicioDe(p)
  if (inicio) {
    estado.processos[nome] = { token, pid: filho.pid, inicio }
    salvarEstado(estado)
  }
}

export const arquivoLog = (nome) => path.join(pastaLogs, `${nome}.log`)

export function lerLog(nome) {
  try {
    return fs.readFileSync(arquivoLog(nome), 'utf8').replace(/\x1b\[[0-9;]*m/g, '')
  } catch {
    return ''
  }
}

// --------------------------------------------------------- comandos e ambiente

/** Ambiente do usuário sem o que o npm e um shell configurado para o Balcão deixariam vazar. */
export function ambienteBase() {
  const env = { ...process.env }
  for (const nome of Object.keys(env)) {
    if (/^npm_(package|lifecycle|command|execpath|node_execpath)|^npm_config_local_prefix$|^VITE_|^GIT_/i.test(nome)) delete env[nome]
  }
  return { ...env, NODE_ENV: 'development' }
}

const emAndamento = new Set()
let comandosInterrompidos = false

/** Encerra um comando auxiliar com todos os seus descendentes e só volta quando o grupo acabar. */
async function encerrarComando(filho) {
  const grupo = filho.pid
  if (!grupo) return []
  const conhecidos = new Set()
  const chave = (p) => `${p.pid}:${inicioDe(p)}`
  let sinal = 'SIGTERM'
  let proximoSinal = 0
  for (;;) {
    const membros = listarProcessos().filter((p) => p.pgid === grupo)
    if (!membros.length) return []
    // O líder é filho direto: até o Node registrar a saída dele, o PID não pode ser reutilizado.
    // Depois disso, um membro já conhecido prova que o grupo é o mesmo, pois ele nunca ficou vazio.
    const liderVivo = filho.exitCode === null && filho.signalCode === null
    if (!liderVivo && !membros.some((p) => conhecidos.has(chave(p)))) {
      return [`Um comando auxiliar terminou e não posso comprovar de quem são estes processos:\n${descreverProcessos(membros)}`]
    }
    for (const p of membros) conhecidos.add(chave(p))
    if (sinal && Date.now() >= proximoSinal) {
      sinalizar(grupo, sinal)
      proximoSinal = Date.now() + 8000
      sinal = sinal === 'SIGTERM' ? 'SIGKILL' : null
    }
    await esperar(100)
  }
}

/** Interrompe os comandos auxiliares, espera o fim deles e impede que outros comecem. */
export async function interromperComandos() {
  comandosInterrompidos = true
  return (await Promise.all([...emAndamento].map(encerrarComando))).flat()
}

/** Roda um comando até o fim e devolve a saída padrão. */
export function executar(comando, args, { cwd = raiz, env = ambienteBase() } = {}) {
  return new Promise((resolve, reject) => {
    if (comandosInterrompidos) throw new ErroAmbiente('Interrompido.')
    const filho = spawn(comando, args, {
      cwd,
      // o Prisma verifica versões num processo solto, que escaparia da interrupção
      env: { ...env, CHECKPOINT_DISABLE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true, // grupo próprio, para alcançar também os descendentes
    })
    emAndamento.add(filho)
    let saida = ''
    let tudo = ''
    filho.stdout.on('data', (d) => {
      saida += d
      tudo += d
    })
    filho.stderr.on('data', (d) => (tudo += d))
    filho.on('error', (err) => {
      emAndamento.delete(filho)
      reject(new ErroAmbiente(`Não foi possível executar ${comando}: ${err.message}`))
    })
    filho.on('close', (codigo) => {
      emAndamento.delete(filho)
      if (codigo === 0) resolve(saida)
      else reject(new ErroAmbiente(`Falhou: ${comando} ${args.join(' ')}\n${tudo.trim().split('\n').slice(-25).join('\n')}`))
    })
  })
}

// ---------------------------------------------------------------------- docker

export function compose(...args) {
  return executar('docker', ['compose', '-p', projeto, '--project-directory', raiz, '-f', path.join(raiz, 'docker-compose.yml'), ...args], {
    env: { ...ambienteBase(), BALCAO_CAMINHO: raiz },
  })
}

const linhas = (texto) => texto.split('\n').map((l) => l.trim()).filter(Boolean)

/** Container e volume do projeto desta cópia. Falha se algum pertencer a outro caminho. */
export async function recursosDocker() {
  const containers = linhas(await executar('docker', ['ps', '-aq', '--filter', `label=com.docker.compose.project=${projeto}`]))
  const nomeVolume = `${projeto}_pgdata`
  const volumes = linhas(await executar('docker', ['volume', 'ls', '-q', '--filter', `name=${nomeVolume}`])).filter((v) => v === nomeVolume)

  const conferir = async (tipo, nome, args) => {
    const rotulos = JSON.parse(await executar('docker', args)) ?? {}
    if (rotulos['com.docker.compose.project'] !== projeto || rotulos['balcao.caminho'] !== raiz) {
      throw new ErroAmbiente(`O ${tipo} ${nome} não está identificado como desta cópia (${raiz}). Nada foi feito com ele.`)
    }
  }
  for (const c of containers) await conferir('container', c, ['inspect', c, '--format', '{{json .Config.Labels}}'])
  for (const v of volumes) await conferir('volume', v, ['volume', 'inspect', v, '--format', '{{json .Labels}}'])
  return { containers, volume: volumes[0] }
}

/** Imprime o erro e define o código de saída. */
export function reportarErro(err) {
  console.error(`\nErro: ${err instanceof ErroAmbiente ? err.message : err.stack}`)
  process.exitCode = 1
}
