// Cópias temporárias do repositório para testar a subida e a derrubada de verdade.
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const origem = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
export const esperar = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export function git(cwd, ...args) {
  return execFileSync('git', ['-c', 'user.name=teste', '-c', 'user.email=teste@localhost', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' })
}

/** Repositório novo só com o que o Git enxerga aqui, inclusive o que ainda não foi commitado. */
export function criarRepositorio(nome) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'balcao-teste-')))
  const raiz = path.join(base, nome)
  const arquivos = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: origem, encoding: 'utf8' })
  for (const f of new Set(arquivos.split('\0').filter(Boolean))) {
    if (fs.existsSync(path.join(origem, f))) fs.cpSync(path.join(origem, f), path.join(raiz, f))
  }
  git(raiz, 'init', '-q', '-b', 'main')
  git(raiz, 'add', '-A')
  git(raiz, 'commit', '-qm', 'copia de teste')
  return { base, raiz }
}

/** Roda um script do ambiente. `filho` permite interromper no meio. */
export function rodar(raiz, script, args = [], env = {}) {
  const filho = spawn(process.execPath, [path.join('scripts', script), ...args], { cwd: raiz, env: { ...process.env, ...env } })
  let saida = ''
  filho.stdout.on('data', (d) => (saida += d))
  filho.stderr.on('data', (d) => (saida += d))
  const fim = new Promise((resolve) => filho.on('close', (codigo, sinal) => resolve({ codigo, sinal, saida })))
  return { filho, fim }
}

export async function subir(raiz, env) {
  const r = await rodar(raiz, 'up.mjs', [], env).fim
  if (r.codigo !== 0) throw new Error(`a subida falhou:\n${r.saida}`)
  const campo = (nome) => r.saida.match(new RegExp(`^\\s+${nome}:\\s+(.+)$`, 'm'))[1]
  return { saida: r.saida, id: r.saida.match(/no ar \((.+)\)/)[1], web: campo('Front'), api: campo('API'), banco: campo('Banco'), anexos: campo('Anexos') }
}

export const derrubar = (raiz, ...args) => rodar(raiz, 'down.mjs', args).fim

export const arquivoEstado = (raiz) => path.join(raiz, '.balcao', 'instance.json')
export const lerEstado = (raiz) => JSON.parse(fs.readFileSync(arquivoEstado(raiz), 'utf8'))
export const gravarEstado = (raiz, e) => fs.writeFileSync(arquivoEstado(raiz), JSON.stringify(e))

/** PIDs com a marca da cópia. */
export function processosDe(id) {
  return execFileSync('ps', ['-A', '-ww', '-o', 'pid=,stat=,args='], { encoding: 'utf8' })
    .split('\n')
    .filter((l) => l.includes(`--balcao-instancia=${id}:`) && !/^\s*\d+\s+Z/.test(l))
    .map((l) => parseInt(l, 10))
    .sort()
}

export const estaVivo = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

export const sql = (id, comando) =>
  execFileSync('docker', ['exec', `balcao-${id}-db-1`, 'psql', '-U', 'balcao', '-v', 'ON_ERROR_STOP=1', '-tAc', comando], { encoding: 'utf8', stdio: 'pipe' }).trim()

export const volumes = (id) =>
  execFileSync('docker', ['volume', 'ls', '-q', '--filter', `name=balcao-${id}_pgdata`], { encoding: 'utf8' }).trim()

export async function http(url, { token, json, form, metodo = json || form ? 'POST' : 'GET' } = {}) {
  const headers = {}
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  const res = await fetch(url, { method: metodo, headers, body: json ? JSON.stringify(json) : form })
  return { status: res.status, corpo: await res.json() }
}

export async function entrar(api, email = 'cliente@balcao.dev', password = 'Cliente@123') {
  const { status, corpo } = await http(`${api}/api/auth/login`, { json: { email, password } })
  if (status !== 200) throw new Error(`login falhou em ${api}: ${status}`)
  return corpo.token
}

/** Limpa as cópias. A pasta só é apagada se a derrubada confirmar que não sobrou nada. */
export async function limpar(base, ...raizes) {
  for (const raiz of raizes) {
    const r = await derrubar(raiz, '--dados')
    if (r.codigo !== 0) throw new Error(`limpeza incompleta, pasta mantida em ${base}:\n${r.saida}`)
  }
  fs.rmSync(base, { recursive: true, force: true })
}
