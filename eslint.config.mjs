// G2 (lint), G5 (variáveis de ambiente), G11 (endereços fixos) e o tipo global do Express na G6.
// Mensagem que começa com "Gn:" sai com esse ID nos gates; as demais são G2.
import tseslint from 'typescript-eslint'

const nomeEstatico = (membro) => (membro.computed ? membro.property.value : membro.property.name)

/** Aceita `objeto.outraCoisa`. Recusa `objeto.proibido` e qualquer uso que daria um apelido ao objeto. */
function usoPermitido(no, proibido) {
  const pai = no.parent
  if (pai.type !== 'MemberExpression' || pai.object !== no) return false
  const nome = nomeEstatico(pai)
  return typeof nome === 'string' && nome !== proibido
}

const ambienteSoNaConfig = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    const acusar = (node) =>
      context.report({ node, message: 'G5: variável de ambiente só é lida em src/config/. Exporte o valor de lá e importe aqui.' })
    const proibidos = { process: 'env', globalThis: 'process', global: 'process' }
    const moduloProcess = (no) => /^(node:)?process$/.test(no?.value ?? '')
    return {
      'Program:exit'(programa) {
        const escopo = context.sourceCode.getScope(programa)
        const globais = [...escopo.through, ...escopo.variables.filter((v) => !v.defs.length).flatMap((v) => v.references)]
        for (const { identifier } of new Set(globais)) {
          if (Object.hasOwn(proibidos, identifier.name) && !usoPermitido(identifier, proibidos[identifier.name])) acusar(identifier)
        }
      },
      MetaProperty(no) {
        if (!usoPermitido(no, 'env')) acusar(no)
      },
      'ImportDeclaration, ExportNamedDeclaration, ExportAllDeclaration, ImportExpression'(no) {
        if (moduloProcess(no.source)) acusar(no)
      },
      "CallExpression[callee.name='require']"(no) {
        if (moduloProcess(no.arguments[0])) acusar(no)
      },
    }
  },
}

const ENDERECO = String.raw`/localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]|:\u002F\u002F[^\u002F]*:\d+|^\u002Ftmp(\u002F|$)/i`
const mensagemEndereco = 'G11: endereço, porta ou pasta fixa só em src/config/. Fora dela, duas cópias do projeto colidem.'
const enderecosFixos = [
  { selector: `Literal[value=${ENDERECO}]`, message: mensagemEndereco },
  { selector: `TemplateElement[value.raw=${ENDERECO}]`, message: mensagemEndereco },
  { selector: "CallExpression[callee.property.name='listen'] > Literal.arguments:first-child", message: mensagemEndereco },
  { selector: "Property[key.name='port'] > Literal.value", message: mensagemEndereco },
]
const tipoGlobalDoExpress = {
  selector: "TSQualifiedName[left.name='Express']",
  message: 'G6: services não conhecem o HTTP. Declare no service só os campos de que ele precisa.',
}

export default tseslint.config(
  // só o que é gerado; nada de src fica de fora
  { ignores: ['api/dist/**', 'web/dist/**'] },
  {
    files: ['{api,web}/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'],
    extends: [tseslint.configs.recommended],
    linterOptions: { noInlineConfig: true }, // comentário eslint-disable não desliga nada e ainda gera aviso
    rules: {
      // o Express reconhece o tratador de erros pelos 4 parâmetros, então `_next` precisa existir
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/ban-ts-comment': [
        'error',
        { 'ts-ignore': true, 'ts-expect-error': true, 'ts-nocheck': true, 'ts-check': false },
      ],
    },
  },
  {
    files: ['{api,web}/src/**'],
    ignores: ['{api,web}/src/config/**'],
    plugins: { balcao: { rules: { 'ambiente-so-na-config': ambienteSoNaConfig } } },
    rules: {
      'balcao/ambiente-so-na-config': 'error',
      'no-restricted-syntax': ['error', ...enderecosFixos],
    },
  },
  {
    files: ['api/src/services/**'],
    rules: { 'no-restricted-syntax': ['error', ...enderecosFixos, tipoGlobalDoExpress] },
  },
)
