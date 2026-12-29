# Balcão

Central de chamados. Clientes abrem chamados, uma IA faz a triagem (categoria e prioridade) em segundo plano, atendentes assumem, respondem e resolvem, e o admin acompanha as estatísticas.

- `api/`: API em Express + Prisma e o worker de triagem.
- `web/`: front em React + Vite.
- `blackbox/`: testes caixa-preta da API.

## Pré-requisitos

- Linux, macOS ou WSL
- Node.js 22.13 ou superior na linha 22, 24, ou 26 em diante. As linhas 23 e 25 ficam de fora: o dependency-cruiser e o Vitest não as suportam.
- Docker com `docker compose`

## Como rodar

Na raiz do projeto:

```bash
npm run up
```

O comando instala as dependências, ativa o hook de pre-commit, sobe o banco, aplica as migrations e a seed e inicia a API, o front e o worker. No fim, ele informa os endereços, o banco, a pasta de anexos e a dos logs. Abra o endereço do front.

O endereço da API é a URL-base. O endpoint de health fica em `/api/health`:

```text
API:    http://localhost:<porta>
Health: http://localhost:<porta>/api/health
```

Para ativar o hook, o comando grava `core.hooksPath=.githooks` na configuração Git local do repositório, na primeira execução ou sempre que o valor for outro. É isso que faz o Git executar o `.githooks/pre-commit`. Se o valor já estiver correto, nada é alterado. A configuração vale para todas as worktrees do repositório e não modifica arquivos versionados.

Pode rodar de novo quando quiser: ele reinicia os processos desta cópia e mantém os dados. Faça isso depois de mudar a API ou o worker; o front se atualiza sozinho.

```bash
npm run down              # derruba esta cópia e mantém banco e anexos
npm run down -- --dados   # derruba e apaga os dados desta cópia
```

O `--dados` não tem volta. Ele apaga o banco, os anexos, os logs, as portas gravadas e o segredo JWT da cópia. A próxima subida recria a seed e gera outro segredo, então quem estava logado precisa entrar de novo.

### Várias cópias ao mesmo tempo

Cada worktree tem as suas portas, o seu banco, os seus anexos e o seu worker:

```bash
git worktree add ../outra-copia
cd ../outra-copia && npm run up
```

O estado de cada cópia fica em `.balcao/`, que o Git ignora. Não apague essa pasta com a cópia no ar. Antes de mover ou remover uma worktree, rode `npm run down -- --dados` nela; senão, o banco fica órfão no Docker.

## Contas da seed

| Papel | E-mail | Senha |
|---|---|---|
| admin | `admin@balcao.dev` | `Admin@123` |
| atendente | `agente@balcao.dev` | `Agente@123` |
| cliente | `cliente@balcao.dev` | `Cliente@123` |

## IA

Por padrão a API usa o modo fake, que classifica os chamados por palavras-chave e não precisa de chave nenhuma. Para usar a OpenAI, suba com `AI_MODE=openai OPENAI_API_KEY=<chave> npm run up`. Isso vale só para aquela subida e não fica gravado: um `npm run up` seguinte sem as variáveis volta ao modo fake.

## Testes

**Unitários**, dentro de `api/` (não precisam de banco):

```bash
npm test
```

**Integração**, dentro de `api/`, com a cópia no ar. Eles usam um banco separado, `balcao_test`. Troque `<porta>` pela porta do banco informada na subida:

```bash
export DATABASE_URL_TEST=postgresql://balcao:balcao@127.0.0.1:<porta>/balcao_test
DATABASE_URL=$DATABASE_URL_TEST npx prisma migrate deploy
npm run test:integration
```

**Caixa-preta**, com a cópia no ar. Troque `<API>` pelo endereço da API informado na subida:

```bash
cd blackbox && npm ci && API_URL=<API> npm test
```

**Ambiente**, na raiz. Sobe e derruba cópias temporárias para testar isolamento, concorrência e recuperação:

```bash
npm run test:ambiente
```

A suíte leva de 80 a 90 segundos e pode ocupar cerca de 4 GB da pasta temporária do sistema, porque cada cópia instala as próprias dependências. Se faltar espaço, ela falha com `ENOSPC`.

## Gates

```bash
npm run gates                  # todas as regras
npm run gates -- tipos lint    # só algumas: tipos, lint, testes, camadas, uso
```

O comando roda todas as verificações, mesmo que alguma falhe, e termina com uma linha por violação: a regra e o arquivo. Precisa das dependências que o `npm run up` instala.

| Regra | O que barra | Ferramenta |
|---|---|---|
| G1 | Erro de tipo em `api/` e `web/` | TypeScript |
| G2 | Erro ou aviso de lint, variável ou import sem uso, `any`, comentário de supressão | ESLint |
| G3 | Teste unitário da API falhando | Vitest |
| G4 | `api/src/http/` importando `@prisma/client` ou `repositories/` | dependency-cruiser |
| G5 | `process.env` e `import.meta.env` fora de `src/config/` | ESLint |
| G6 | `api/src/services/` importando Express, multer ou `http/`, mesmo só o tipo | dependency-cruiser e ESLint |
| G7 | `openai` fora de `api/src/integrations/` | dependency-cruiser |
| G8 | `web/` importando arquivos de `api/`, mesmo só o tipo | dependency-cruiser |
| G9 | Import circular | dependency-cruiser |
| G10 | Arquivo, export ou dependência sem uso | knip |
| G11 | Endereço, porta ou pasta `/tmp` fixa em `api/src/` e `web/src/`, fora de `config/` | ESLint |
| G12 | Prisma usado em `api/src/` fora de `repositories/` | dependency-cruiser |

As duas últimas são regras próprias:

- **G11**: endereço fixo impedia duas cópias de rodar juntas. O front tinha a URL da API escrita em três lugares; bastava esquecer um para uma cópia falar com a API da outra.
- **G12**: o worker abria a própria conexão e repetia consultas do repository. A G4 só cobre as rotas; esta cobre o worker, os services e o que vier depois.

Para ver cada uma barrar, aplique o exemplo, rode os gates e desfaça:

```bash
git apply scripts/exemplos-gates/G11.patch   # ou G12.patch
npm run gates
git apply -R scripts/exemplos-gates/G11.patch
```

O hook em `.githooks/pre-commit` roda tipo e lint antes de cada commit e o bloqueia se falharem. Ele verifica os arquivos como estão no disco, não só o que foi para o stage.

Depois de mudar a configuração de um gate, confira com o kit se as regras ainda barram. Ele exige o `git status` limpo, planta uma violação por vez e desfaz tudo:

```bash
bash kit-gates/verificar.sh . "npm run gates"      # todas as violações do kit
bash kit-gates/verificar.sh . "npm run gates" G4   # só as de uma regra
```

O kit cobre de G1 a G10; para a G11 e a G12, use os exemplos acima.

Limites conhecidos: a G4 não vê um repository repassado por outro módulo, por isso `api/src/composition.ts` só deve exportar services. A G10 não acusa um tipo exportado que faz parte da assinatura de uma função em uso.

## Decisões

**Isolamento das cópias.** Cada worktree tem uma identidade derivada do caminho da pasta. Dela saem o nome do projeto no Docker, com um Postgres e um volume só da cópia, e o ponto de partida para procurar portas livres. As portas da API e do front ficam gravadas e são reaproveitadas enquanto estiverem livres; a do banco é escolhida pelo Docker. Anexos, logs, estado e segredo JWT ficam em `.balcao/`. Cada processo leva uma marca da cópia, e o `down` só encerra o que consegue comprovar que é dela.

**Correção das violações.** As regras vieram primeiro, e o código foi corrigido até passar, sem supressões e sem mudar a API:

- **Camadas:** as rotas deixaram de acessar o banco e chamam services, ligados aos repositories em `api/src/composition.ts`. Os erros de negócio foram para `api/src/domain/errors.ts`, e os services não conhecem mais o Express. O worker passou a usar o repository.
- **Configuração:** variáveis de ambiente e endereços padrão ficam só em `api/src/config/env.ts` e `web/src/config/env.ts`.
- **Front:** declara os próprios tipos em vez de importar os da API.
- **Tipos e código morto:** `any` virou tipo real, e saíram o arquivo, os exports e as dependências sem uso.

**Documentação para agentes.** O `CLAUDE.md` antigo citava pastas e comandos que não existiam e mandava usar `any`. Agora ele só aponta para o [AGENTS.md](AGENTS.md), um índice de até 60 linhas. O detalhe fica neste README, e os erros dos agentes, com o que mudou por causa deles, no [registro de incidentes](docs/incidentes.md).

## Problemas comuns

- **A subida falhou**: a mensagem mostra o fim do log. Os logs completos ficam em `.balcao/logs/`.
- **Chamado fica "Em triagem" para sempre**: o worker caiu. Veja `.balcao/logs/worker.log` e rode `npm run up`.
- **Erro de CORS no navegador**: abra o front pelo endereço informado, com `localhost`, e não `127.0.0.1`.
- **"Já existe um `npm run up` ou `npm run down` em andamento"**: espere o outro terminar. Se ele morreu, basta rodar de novo.
- **Processos que "o estado não explica"**: `.balcao/instance.json` foi apagado ou estragado. O comando lista os processos e mostra como encerrá-los.
- **Voltar o banco ao começo**: `npm run down -- --dados` e `npm run up`.
