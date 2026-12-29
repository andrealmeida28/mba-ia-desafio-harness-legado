# Registro de incidentes

Erros reais de agentes neste projeto e a mudança no harness que evita a repetição de cada um.

Os três defeitos foram corrigidos antes do commit. Por isso o código com defeito não aparece no histórico: cada hash aponta para o commit que já contém a correção.

## Incidente 01: o `up` podia iniciar um segundo worker

- **O que aconteceu:** ao reler os scripts de ambiente que tinha escrito, o agente viu que o `npm run up` podia iniciar um segundo worker com o primeiro ainda no ar. O risco foi achado na revisão; não há registro de duplicação em uso.
- **Causa:** se o PID ou o horário de início gravado não batesse com o processo, o script dava o worker como morto, mesmo com o processo que leva o token dele ainda no ar.
- **Risco:** dois workers no mesmo banco, disputando os mesmos chamados.
- **Melhoria:** `scripts/instancia.mjs` trata esse caso como `divergente`. O `up` para, mostra o processo e não encerra nem inicia nada no lugar dele.
- **Como verificar:** há teste de regressão, "registro que não confere com o processo vivo", que falhava na versão anterior. Na raiz:

  ```bash
  node --test --test-name-pattern='registro que não confere' scripts/testes/processos.test.mjs
  ```

- **Commit:** `a110b22f5f0a5a696e4beead6c30d85c715e10f9`

## Incidente 02: o gate sujava o repositório

- **O que aconteceu:** no protótipo dos gates, rodar a verificação de testes criava a pasta `api/.vitest/`. O kit do professor exige `git status` limpo e se recusou a rodar.
- **Causa:** o agente usou o reporter JSON do Vitest sem verificar onde ele grava o relatório por padrão.
- **Impacto:** cada execução dos gates deixava um arquivo não rastreado, e o kit ficava bloqueado.
- **Melhoria:** `scripts/gates.mjs` grava o relatório numa pasta temporária fora do repositório e a apaga no fim, mesmo em caso de erro.
- **Como verificar:** o kit cobre este caso, pois avisa e falha se o repositório não voltar limpo. Com o `git status` limpo, na raiz:

  ```bash
  bash kit-gates/verificar.sh . "npm run gates" G3
  ```

- **Commit:** `342eba1f47cbb487b47744e03fabd7a3d9790a36`

## Incidente 03: a G3 falhava sem apontar o arquivo

- **O que aconteceu:** com uma promise rejeitada fora de um teste, a G3 falhava, mas não dizia em qual arquivo. Testes que falham do modo comum já eram identificados.
- **Causa:** o relatório JSON do Vitest não traz esse tipo de erro. O agente contava com uma saída que o Vitest não emite só com esse reporter e deu o caso por resolvido sem testar.
- **Impacto:** a lista final descumpria o formato "regra e arquivo", e quem lesse não saberia onde corrigir.
- **Melhoria:** `scripts/gates.mjs` usa também o reporter padrão, que informa o arquivo de origem, e o inclui na lista de violações.
- **Como verificar:** não há teste de regressão próprio, e o kit não cobre este caso. A conferência é manual, na raiz:

  ```bash
  printf "import { test } from 'vitest'\ntest('passa', () => {\n  void Promise.reject(new Error('solta'))\n})\n" > api/src/services/promise-solta.test.ts
  npm run gates -- testes   # falha e lista: G3 api/src/services/promise-solta.test.ts
  rm api/src/services/promise-solta.test.ts
  ```

- **Commit:** `342eba1f47cbb487b47744e03fabd7a3d9790a36`
