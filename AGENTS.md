# Balcão: guia para agentes

Central de chamados: API em Express + Prisma e worker de triagem (`api/`), front em React + Vite (`web/`).
Este arquivo é um índice; o detalhe está no [README.md](README.md). Responda em português.

## Ambiente (na raiz)

- `npm run up`: instala, migra, semeia e inicia banco, API, front e worker. Pode repetir; os dados ficam.
- `npm run down`: derruba só esta cópia e mantém os dados.
- `npm run down -- --dados`: derruba e **apaga** banco, anexos, logs, portas gravadas e segredo JWT desta cópia.

Cada worktree tem portas, banco, anexos e worker próprios. Use os endereços que o `up` imprime no fim (`Front`, `API`, `Banco`, `Anexos`, `Logs`); nunca suponha uma porta. Abaixo, `<API>` é o endereço da linha `API`.

Não rode `docker compose` à mão nem encerre processos pela porta: podem ser de outra cópia. Se a subida falhar, leia a mensagem e `.balcao/logs/`.

## Contas da seed

- admin: `admin@balcao.dev` / `Admin@123`
- atendente: `agente@balcao.dev` / `Agente@123`
- cliente: `cliente@balcao.dev` / `Cliente@123`

## Fluxo de trabalho

1. `npm run up`
2. Faça a alteração. Se mexeu na API ou no worker, rode `npm run up` de novo; o front se atualiza sozinho.
3. `npm run gates`: roda G1 a G12 e lista a regra e o arquivo de cada violação. Corrija a causa.
4. `cd blackbox && npm ci && API_URL=<API> npm test`: o contrato da API, com a cópia no ar.
5. Se mudou `scripts/up.mjs`, `scripts/down.mjs` ou `scripts/instancia.mjs`: `npm run test:ambiente` (veja o custo no README).
6. Se mudou um gate: `bash kit-gates/verificar.sh . "npm run gates"`, com o `git status` limpo.

Teste unitário fica ao lado do código (`api/src/**/*.test.ts`), sem banco: `cd api && npm test`.

## Camadas

- `api/src/http/`: rotas e middlewares. Chama os services prontos de `api/src/composition.ts`, nunca Prisma ou repositories (G4).
- `api/src/services/`: regras de negócio. Não conhece Express, multer nem `http/`, nem por tipo (G6).
- `api/src/repositories/`: único lugar que usa o Prisma, inclusive para o worker (G12).
- `api/src/integrations/`: único lugar que importa `openai` (G7).
- `api/src/jobs/triage-worker.ts`: worker, um processo separado da API.
- `api/src/config/` e `web/src/config/`: únicos lugares com variável de ambiente (G5) e endereço, porta ou `/tmp` fixos (G11).
- `web/` não importa nada de `api/`, nem tipos (G8). Sem import circular (G9) e sem código ou dependência sem uso (G10).

## Restrições

- Não use `any`, comentário de supressão (`eslint-disable`, `@ts-ignore` e afins) nem `git commit --no-verify`. Não afrouxe um gate para passar.
- Não mude rotas, corpos, status ou códigos de erro da API, as contas da seed nem a IA fake por padrão.
- Não edite migration já aplicada (`api/prisma/migrations/`), `kit-gates/` nem `blackbox/`.
- Não mova nem renomeie as pastas e entradas de `api/src/` e `web/src/` listadas em "O que não pode mudar" do [ENUNCIADO.md](ENUNCIADO.md).
- Só faça commit ou push quando pedirem. O hook roda tipo e lint; rode todos os gates antes.

## Onde está o detalhe

- [README.md](README.md): tabela das regras, exemplos de violação, testes de integração, decisões e problemas comuns.
- [docs/incidentes.md](docs/incidentes.md): erros de agentes e o que mudou no harness por causa deles.
