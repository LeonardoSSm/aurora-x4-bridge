# ADR 0001 — Baseline TypeScript em monorepo pnpm

- **Status:** proposto (C00) · **Data:** 2026-12-12 · **Decisores:** Aurora (arquitetura), Sousa (PO)

## Contexto
Repositório vazio. A issue pede Node LTS, lockfile, scripts lint/typecheck/test/build, CI e a organização
`apps/collector`, `packages/contracts`, `packages/save-reader`, sem dependências prematuras.

## Decisão
- **Node:** `^22.13 || >=24` (22 Maintenance LTS e 24 Active LTS em 2026-12); `.nvmrc` = 24. CI roda 22 e 24.
- **pnpm 9.15.9** via `packageManager` + `pnpm-lock.yaml` versionado; `engine-strict`.
- **TypeScript 6.0.3**, ESM (`NodeNext`), `strict` + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes`.
  TS 7.0.2 já existe, mas `typescript-eslint@8.75` declara peer `typescript <6.1`; lint funcional vale mais que
  a versão mais nova. Reavaliar quando typescript-eslint suportar TS 7.
- Build com project references (`tsc -b tsconfig.build.json`); typecheck num único programa sem emissão.
- **Vitest 5** para testes; **ESLint 10** + typescript-eslint `strict`, com regras que proíbem APIs de escrita
  em disco e `child_process` no código de produção.
- **Única dependência de runtime:** `saxes@6.0.0` (ISC). Ver ADR 0004.

## Consequências
- Sem NestJS/React/SQLite/MCP até os ciclos próprios.
- Pacotes internos exportam `dist/`; testes e typecheck resolvem `src/` por alias, sem build prévio.
