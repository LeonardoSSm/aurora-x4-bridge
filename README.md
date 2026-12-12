# Aurora X4 Bridge

Ponte **local e somente leitura** entre X4: Foundations e agentes de IA.
Ciclo atual: **C00 — fundação técnica e prova de viabilidade** (issue #1).

> Estado: PoC offline verificada em save real 9.00; live **não** implementado nem testado
> (ver `docs/feasibility-matrix.md`). Nada aqui escreve na campanha.

## O que funciona hoje

`aurora-x4-collector snapshot` lê um save `.xml` ou `.xml.gz` em streaming e imprime um JSON com:
versão/build, tempo de jogo, indicador `modified`, extensões, caixa do jogador (valor bruto; unidade ainda não
confirmada na UI, provavelmente créditos), naves do jogador
(id, código, classe, macro, setor) e cross-checks contra as estatísticas do próprio jogo.
Campos ausentes são `null`; o que não é extraído aparece como `unsupported`. Formato: `docs/contracts/snapshot.md`.

## Setup

Requisitos: Node `^22.13` ou `>=24` (`.nvmrc` = 24) e pnpm 9 (via Corepack).

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm check          # lint + typecheck + test + build
```

## Uso

```bash
pnpm build
node apps/collector/dist/cli.js snapshot --save fixtures/synthetic-save.xml --pretty
```

Com um save real (o caminho é sempre explícito; recomenda-se restringir a pasta):

```powershell
node apps/collector/dist/cli.js snapshot `
  --save "$env:USERPROFILE\Documents\Egosoft\X4\<steamid>\save\quicksave.xml.gz" `
  --allow-root "$env:USERPROFILE\Documents\Egosoft\X4\<steamid>\save" --pretty
```

Recomendação operacional: copie o save para outra pasta e leia a cópia (evita disputa com OneDrive/Steam Cloud).
O leitor abre o arquivo só para leitura e não grava nada em disco, mas a cópia elimina qualquer risco residual.

Opções: `--max-file-mb`, `--max-uncompressed-mb`, `--timeout-s`, `--pretty`, `--help`.
Exit codes: `0` ok · `2` uso/caminho · `3` arquivo inválido ou limite · `1` interno.

## Estrutura

```
apps/collector          CLI PoC (C00)
packages/contracts      contratos versionados: snapshot, trade-event, primitivas int64/centavos/ms
packages/save-reader    leitor streaming XML/GZIP seguro e somente leitura
fixtures/               saves SINTÉTICOS que espelham paths reais
docs/                   arquitetura, ADRs, schema observado, contratos, viabilidade, protocolo live, evidências
```

## Documentação

- `docs/architecture.md` — visão, organização, limites de confiança
- `docs/adr/` — decisões 0001–0006
- `docs/save-schema-x4-9.00.md` — paths observados no save real e unidade monetária
- `docs/contracts/` — saída da CLI e contrato de trade incremental (dedup, rollback, lacunas)
- `docs/feasibility-matrix.md` — o que foi verificado, pesquisado, hipótese ou pendente
- `docs/live-test-protocol.md` — teste isolado de Lua Log API / Extra UI API (não executado)
- `docs/evidence/c00-evidence.md` — comandos executados e resultados

## Roadmap

| Ciclo | Escopo | Estado |
| --- | --- | --- |
| C00 | pesquisa, arquitetura, PoC | **em homologação** |
| C01 | parser streaming completo de saves e coleta de logs | aguardando aprovação do C00 |
| C02 | telemetria live via adaptador opcional Extra UI API / Lua Log API | depende do protocolo live |
| C03 | persistência SQLite e inteligência econômica | — |
| C04 | API REST NestJS e MCP (loopback) | — |
| C05 | geração/validação de planos industriais XML | — |
| C06 | dashboard React e tempo real | — |
| C07 | alertas e recomendações | — |
| C08 | ordens autorizadas pelo usuário (escopo separado, após revisão de segurança) | — |

## Segurança (resumo)

Somente leitura; sem shell/exec/Lua arbitrário/`RunScriptAction`; API futura em loopback; nenhuma telemetria a
terceiros; testes com extensões só em cópia isolada com backup e autorização do PO; nenhum save, log, dump ou
caminho pessoal versionado (repositório público). Detalhes: `docs/adr/0006-seguranca-e-limites-de-confianca.md`.
