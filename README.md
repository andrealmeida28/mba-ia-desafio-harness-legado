# Balcão

Central de chamados. Clientes abrem chamados, uma IA faz a triagem (categoria e prioridade) em segundo plano, atendentes assumem, respondem e resolvem, e o admin acompanha as estatísticas.

- `api/`: API em Express + Prisma e o worker de triagem.
- `web/`: front em React + Vite.
- `blackbox/`: testes caixa-preta da API.

## Pré-requisitos

- Linux, macOS ou WSL
- Node.js 22.13 ou superior
- Docker com `docker compose`

## Como subir

Na raiz do projeto:

```bash
npm run up
```

O comando instala as dependências, ativa o hook de pre-commit, sobe o banco, aplica as migrations e a seed e inicia a API, o front e o worker. No fim, ele informa os endereços, o banco, a pasta de anexos e a dos logs. Abra o endereço do front.

Pode rodar de novo quando quiser: ele reinicia os processos desta cópia e mantém os dados. Faça isso depois de mudar a API ou o worker; o front se atualiza sozinho.

```bash
npm run down              # derruba esta cópia e mantém banco e anexos
npm run down -- --dados   # derruba e apaga banco e anexos desta cópia
```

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

Por padrão a API usa o modo fake, que classifica os chamados por palavras-chave e não precisa de chave nenhuma. Para usar a OpenAI, suba com `AI_MODE=openai OPENAI_API_KEY=<chave> npm run up`.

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

Limites conhecidos: a G4 não vê um repository repassado por outro módulo, por isso `api/src/composition.ts` só deve exportar services. A G10 não acusa um tipo exportado que faz parte da assinatura de uma função em uso.

## Problemas comuns

- **A subida falhou**: a mensagem mostra o fim do log. Os logs completos ficam em `.balcao/logs/`.
- **Chamado fica "Em triagem" para sempre**: o worker caiu. Veja `.balcao/logs/worker.log` e rode `npm run up`.
- **Erro de CORS no navegador**: abra o front pelo endereço informado, com `localhost`, e não `127.0.0.1`.
- **"Já existe um `npm run up` ou `npm run down` em andamento"**: espere o outro terminar. Se ele morreu, basta rodar de novo.
- **Processos que "o estado não explica"**: `.balcao/instance.json` foi apagado ou estragado. O comando lista os processos e mostra como encerrá-los.
- **Voltar o banco ao começo**: `npm run down -- --dados` e `npm run up`.
