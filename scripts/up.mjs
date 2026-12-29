// Sobe a cópia inteira: banco, migrations, seed, API, front e worker.
const [maior, menor] = process.versions.node.split('.').map(Number)
if (maior < 22 || (maior === 22 && menor < 13)) {
  console.error(`O Balcão precisa do Node 22.13 ou superior (este é o ${process.versions.node}).`)
  process.exit(1)
}

const { default: crypto } = await import('node:crypto')
const { default: fs } = await import('node:fs')
const { default: net } = await import('node:net')
const { default: path } = await import('node:path')
const inst = await import('./instancia.mjs')
const { ErroAmbiente, raiz } = inst

const pastaApi = path.join(raiz, 'api')
const pastaWeb = path.join(raiz, 'web')
const FAIXAS = { api: 4200, web: 5200 } // 800 portas cada; fora das bloqueadas pelos navegadores
const TENTATIVAS = 3
const TENTATIVAS_MIGRATION = 5

let estado
let interrompido = false

const etapa = (texto) => {
  if (interrompido) throw new ErroAmbiente('Subida interrompida.')
  console.log(`- ${texto}`)
}

async function interromper() {
  if (interrompido) return
  interrompido = true
  console.error('\nInterrompido. Encerrando o que esta subida iniciou...')
  try {
    // o lock vive com este processo: só sair depois que tudo tiver terminado
    const pendencias = await inst.interromperComandos()
    if (estado) pendencias.push(...(await inst.encerrarProcessos(estado)))
    for (const p of pendencias) console.error(p)
  } catch (err) {
    inst.reportarErro(err)
  }
  process.exit(130)
}

async function recuperarEstado() {
  const lido = inst.lerEstado()
  const valido = lido.situacao === 'valido'
  const soltos = inst.naoRegistrados(valido ? lido.estado : undefined)
  if (soltos.length) {
    throw new ErroAmbiente(
      `Há processos desta cópia no ar, mas o estado em .balcao não os explica (${lido.situacao}). ` +
        `Subir agora criaria um segundo worker no mesmo banco.\n${inst.descreverProcessos(soltos)}`,
    )
  }
  if (!valido) {
    if (lido.situacao !== 'ausente') {
      console.log(`  Estado ${lido.situacao} descartado (guardado em .balcao/instance.json.descartado).`)
      if (lido.estado) console.log(`  Ele era da cópia ${lido.estado.id}, em ${lido.estado.caminho}. Nada dela foi tocado.`)
      inst.arquivarEstado()
    }
    return inst.novoEstado()
  }
  return lido.estado
}

async function instalar(pastaProjeto) {
  const lockfile = fs.readFileSync(path.join(pastaProjeto, 'package-lock.json'))
  const hash = crypto.createHash('sha256').update(lockfile).digest('hex')
  const selo = path.join(pastaProjeto, 'node_modules', '.balcao-lock')
  if (fs.existsSync(selo) && fs.readFileSync(selo, 'utf8') === hash) return
  etapa(`instalando dependências ${pastaProjeto === raiz ? 'dos gates' : `de ${path.basename(pastaProjeto)}/`}`)
  await inst.executar('npm', ['ci', '--include=dev', '--no-audit', '--no-fund'], { cwd: pastaProjeto })
  fs.writeFileSync(selo, hash)
}

/** Aponta o Git para .githooks/. A configuração é do repositório e vale para todas as worktrees. */
async function ativarHook() {
  const git = (...args) => inst.executar('git', args)
  const dentroDoGit = await git('rev-parse', '--git-dir').then(() => true, () => false)
  if (!dentroDoGit) return console.log('  Esta pasta não é um repositório Git; o hook de pre-commit não foi ativado.')
  for (let tentativa = 1; ; tentativa++) {
    // caminho relativo: cada worktree usa o hook da própria cópia
    const atual = await git('config', '--local', '--get', 'core.hooksPath').catch(() => '')
    if (atual.trim() === '.githooks') return
    try {
      await git('config', '--local', 'core.hooksPath', '.githooks')
      etapa('hook de pre-commit ativado')
      return
    } catch (err) {
      // outra worktree subindo agora pode estar com o .git/config travado
      if (tentativa === 10) throw err
      await inst.esperar(100 + crypto.randomInt(200))
    }
  }
}

/** O Postgres responde pelo host? O healthcheck só prova que ele responde dentro do container. */
async function bancoResponde(porta) {
  const pedidoSsl = Buffer.from([0, 0, 0, 8, 4, 210, 22, 47]) // o Postgres responde "S" ou "N"
  const perguntar = () =>
    new Promise((resolve) => {
      const conexao = net.connect(porta, '127.0.0.1', () => conexao.write(pedidoSsl))
      conexao.setTimeout(1000, () => conexao.destroy())
      conexao.on('data', (d) => {
        resolve(d[0] === 0x53 || d[0] === 0x4e)
        conexao.destroy()
      })
      conexao.on('error', () => {})
      conexao.on('close', () => resolve(false))
    })
  const limite = Date.now() + 10_000
  while (Date.now() < limite) {
    if (await perguntar()) return true
    await inst.esperar(200)
  }
  return false
}

async function subirBanco() {
  await inst.recursosDocker() // recusa volume ou container de outro caminho
  for (const extra of [[], ['--force-recreate']]) {
    await inst.compose('up', '-d', '--wait', '--wait-timeout', '180', ...extra)
    const porta = Number((await inst.compose('port', 'db', '5432')).trim().split(':').pop())
    if (porta && (await bancoResponde(porta))) return `postgresql://balcao:balcao@127.0.0.1:${porta}/balcao`
    if (!extra.length) etapa('o banco não respondeu pelo host; recriando o container (os dados ficam no volume)')
  }
  throw new ErroAmbiente(`O banco está no ar, mas não responde pelo host.\n${await inst.compose('ps', '-a')}`)
}

/** Repete só no P1001 (banco inacessível), com limite. É seguro: migrate deploy aplica apenas o que falta. */
async function migrar(prisma, env) {
  for (let tentativa = 1; ; tentativa++) {
    try {
      return await inst.executar(process.execPath, [prisma, 'migrate', 'deploy'], { cwd: pastaApi, env })
    } catch (err) {
      if (tentativa === TENTATIVAS_MIGRATION || !/^Error: P1001:/m.test(err.message)) throw err
      etapa('o banco recusou a conexão da migration; tentando de novo')
      await inst.esperar(1000)
    }
  }
}

async function portaLivre(porta) {
  // o endereço geral sozinho não basta: no macOS ele convive com um 127.0.0.1 já ocupado
  for (const host of [undefined, '127.0.0.1', '::1']) {
    const livre = await new Promise((resolve) => {
      const servidor = net.createServer()
      servidor.once('error', (err) => resolve(err.code !== 'EADDRINUSE' && err.code !== 'EACCES'))
      servidor.listen({ port: porta, host }, () => servidor.close(() => resolve(true)))
    })
    if (!livre) return false
  }
  return true
}

async function escolherPortas(tentativa) {
  const gravadas = tentativa === 1 && estado.portas
  if (gravadas && (await portaLivre(gravadas.api)) && (await portaLivre(gravadas.web))) return gravadas
  // da segunda tentativa em diante, um ponto aleatório evita que duas cópias se persigam
  const inicio = tentativa === 1 ? inst.semente : crypto.randomInt(800)
  const portas = {}
  for (const [nome, base] of Object.entries(FAIXAS)) {
    for (let i = 0; i < 800 && !portas[nome]; i++) {
      const porta = base + ((inicio + i) % 800)
      if (await portaLivre(porta)) portas[nome] = porta
    }
    if (!portas[nome]) throw new ErroAmbiente(`Nenhuma porta livre entre ${base} e ${base + 799}.`)
  }
  return portas
}

const vivo = (nome) => inst.localizar(nome, estado.processos[nome]).situacao === 'vivo'

/** Espera a prova de que o serviço é o nosso. Devolve false se ele perdeu a porta para outro. */
async function validar(nome, prova) {
  const limite = Date.now() + 60_000
  while (Date.now() < limite) {
    if (interrompido) throw new ErroAmbiente('Subida interrompida.')
    if (!vivo(nome)) {
      if (/EADDRINUSE|is already in use/.test(inst.lerLog(nome))) return false
      throw new ErroAmbiente(`${nome} encerrou ao iniciar.\n${inst.lerLog(nome).trim().split('\n').slice(-20).join('\n')}`)
    }
    try {
      if (await prova(inst.lerLog(nome))) return true
    } catch {
      // ainda não responde
    }
    await inst.esperar(200)
  }
  throw new ErroAmbiente(`${nome} não respondeu como esperado em 60s. Veja ${inst.arquivoLog(nome)}`)
}

const buscar = (url) => fetch(url, { signal: AbortSignal.timeout(5000) })

async function iniciarServicos(databaseUrl) {
  for (let tentativa = 1; tentativa <= TENTATIVAS; tentativa++) {
    estado.portas = await escolherPortas(tentativa)
    const api = `http://localhost:${estado.portas.api}`
    const web = `http://localhost:${estado.portas.web}`
    const base = inst.ambienteBase()
    const envApi = {
      ...base,
      DATABASE_URL: databaseUrl,
      PORT: String(estado.portas.api),
      WEB_ORIGIN: web,
      UPLOAD_DIR: inst.pastaAnexos,
      JWT_SECRET: estado.segredoJwt,
      AI_MODE: process.env.AI_MODE || 'fake',
      TRIAGE_INTERVAL_MS: '2000',
    }

    etapa(`iniciando API (${estado.portas.api}) e front (${estado.portas.web})`)
    inst.iniciarProcesso(estado, 'api', { cwd: pastaApi, args: ['--import', 'tsx', 'src/main.ts'], env: envApi })
    inst.iniciarProcesso(estado, 'web', {
      cwd: pastaWeb,
      args: ['node_modules/vite/bin/vite.js', '--port', String(estado.portas.web), '--strictPort', '--'],
      env: { ...base, VITE_API_URL: api },
    })

    const provas = await Promise.all([
      validar('api', async (log) => {
        if (!log.includes(`API rodando em ${api}`)) return false
        const res = await buscar(`${api}/api/health`)
        // só a nossa API libera o CORS para o nosso front
        return res.status === 200 && res.headers.get('access-control-allow-origin') === web
      }),
      validar('web', async (log) => {
        if (!log.includes(`${web}/`)) return false
        // o Vite só entrega arquivos da própria cópia
        const arquivo = path.join(pastaWeb, 'package.json').split('/').map(encodeURIComponent).join('/')
        const res = await buscar(`${web}/@fs${arquivo}`)
        return JSON.parse(await res.text()).name === 'balcao-web' && (await buscar(`${web}/`)).status === 200
      }),
    ])

    if (provas.every(Boolean)) {
      etapa('iniciando o worker de triagem')
      inst.iniciarProcesso(estado, 'worker', { cwd: pastaApi, args: ['--import', 'tsx', 'src/jobs/triage-worker.ts'], env: envApi })
      await validar('worker', (log) => log.includes('worker de triagem rodando'))
      for (const nome of ['api', 'web', 'worker']) {
        if (!vivo(nome)) throw new ErroAmbiente(`${nome} caiu logo depois de iniciar. Veja ${inst.arquivoLog(nome)}`)
      }
      return { api, web }
    }

    console.log('  Outra aplicação ocupou uma das portas. Tentando outro par.')
    const pendencias = await inst.encerrarProcessos(estado)
    if (pendencias.length) throw new ErroAmbiente(pendencias.join('\n'))
  }
  throw new ErroAmbiente(`Não consegui um par de portas em ${TENTATIVAS} tentativas.`)
}

async function subir() {
  inst.obterLock()
  process.on('SIGINT', interromper)
  process.on('SIGTERM', interromper)
  process.on('SIGHUP', interromper)

  console.log(`Subindo o Balcão (${inst.id})`)
  inst.prepararPastas()
  await inst.executar('docker', ['info', '--format', '{{.ServerVersion}}']).catch(() => {
    throw new ErroAmbiente('O Docker não está respondendo. Inicie o Docker e rode de novo.')
  })
  estado = await recuperarEstado()
  estado.segredoJwt ??= inst.novoSegredo()
  inst.salvarEstado(estado)

  if (Object.keys(estado.processos).length) {
    etapa('encerrando os processos da subida anterior desta cópia')
    const pendencias = await inst.encerrarProcessos(estado)
    if (pendencias.length) throw new ErroAmbiente(pendencias.join('\n'))
  }

  try {
    await instalar(raiz)
    await ativarHook()
    await instalar(pastaApi)
    await instalar(pastaWeb)

    etapa('subindo o banco')
    const databaseUrl = await subirBanco()

    etapa('aplicando migrations e seed')
    const env = { ...inst.ambienteBase(), DATABASE_URL: databaseUrl, PRISMA_HIDE_UPDATE_MESSAGE: '1' }
    const prisma = path.join('node_modules', 'prisma', 'build', 'index.js')
    await inst.executar(process.execPath, [prisma, 'generate'], { cwd: pastaApi, env })
    await migrar(prisma, env)
    await inst.executar(process.execPath, ['--import', 'tsx', 'prisma/seed.ts'], { cwd: pastaApi, env })

    const { api, web } = await iniciarServicos(databaseUrl)
    console.log(`
Balcão no ar (${inst.id})

  Front:   ${web}
  API:     ${api}
  Banco:   ${databaseUrl}
  Anexos:  ${inst.pastaAnexos}
  Logs:    ${inst.pastaLogs}

Derrubar: npm run down`)
  } catch (err) {
    if (!interrompido) for (const p of await inst.encerrarProcessos(estado)) console.error(p)
    throw err
  }
}

subir().catch((err) => {
  if (!interrompido) inst.reportarErro(err)
})
