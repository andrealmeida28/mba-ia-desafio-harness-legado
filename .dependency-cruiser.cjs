// Regras de camada: G4, G6, G7, G8, G9 e G12. O nome da regra é o ID que os gates imprimem.
const pacote = (nome) => `(^|node_modules/)(@types/)?${nome}(/|$)`
const PRISMA = [pacote('@prisma/client'), pacote('[.]prisma/client')]

module.exports = {
  forbidden: [
    {
      name: 'G4',
      comment: 'A camada HTTP não acessa o banco: ela chama services, montados em api/src/composition.ts.',
      severity: 'error',
      from: { path: '^api/src/http/' },
      to: { path: ['^api/src/repositories/', ...PRISMA] },
    },
    {
      name: 'G6',
      comment: 'Services não conhecem o HTTP, nem por tipo.',
      severity: 'error',
      from: { path: '^api/src/services/' },
      to: { path: ['^api/src/http/', pacote('express'), pacote('express-serve-static-core'), pacote('multer')] },
    },
    {
      name: 'G7',
      comment: 'O pacote openai só entra por api/src/integrations/.',
      severity: 'error',
      from: { pathNot: '^api/src/integrations/' },
      to: { path: pacote('openai') },
    },
    {
      name: 'G8',
      comment: 'O front não importa arquivos da API, nem por tipo.',
      severity: 'error',
      from: { path: '^web/' },
      to: { path: '^api/' },
    },
    {
      name: 'G9',
      comment: 'Sem import circular, inclusive só de tipos.',
      severity: 'error',
      from: { path: '^(api|web)/src/' },
      to: { circular: true },
    },
    {
      name: 'G12',
      comment: 'O Prisma fica em api/src/repositories/. API e worker usam os repositories.',
      severity: 'error',
      from: { path: '^api/src/', pathNot: '^api/src/repositories/' },
      to: { path: ['^api/src/repositories/prisma[.]ts$', ...PRISMA] },
    },
  ],
  options: {
    // sem isto, imports só de tipo somem antes da análise e G6 e G8 deixam de vê-los
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'api/tsconfig.json' },
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '^(api|web)/(node_modules|dist)/.*/node_modules/' },
  },
}
