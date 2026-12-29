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

O comando instala as dependências, sobe o banco, aplica as migrations e a seed e inicia a API, o front e o worker. No fim, ele informa os endereços, o banco, a pasta de anexos e a dos logs. Abra o endereço do front.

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

## Problemas comuns

- **A subida falhou**: a mensagem mostra o fim do log. Os logs completos ficam em `.balcao/logs/`.
- **Chamado fica "Em triagem" para sempre**: o worker caiu. Veja `.balcao/logs/worker.log` e rode `npm run up`.
- **Erro de CORS no navegador**: abra o front pelo endereço informado, com `localhost`, e não `127.0.0.1`.
- **"Já existe um `npm run up` ou `npm run down` em andamento"**: espere o outro terminar. Se ele morreu, basta rodar de novo.
- **Processos que "o estado não explica"**: `.balcao/instance.json` foi apagado ou estragado. O comando lista os processos e mostra como encerrá-los.
- **Voltar o banco ao começo**: `npm run down -- --dados` e `npm run up`.
