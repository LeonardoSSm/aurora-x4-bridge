# Aurora X4 Bridge

Ponte **local e somente leitura** entre X4: Foundations e agentes de IA.
Ciclo atual: **C01 — extração econômica, receita por nave, estações e leitura concorrente segura** (issue #3).
C00 (fundação técnica, issue #1) homologado e integrado.

> Estado: leitura offline verificada em saves reais 9.00, inclusive com o jogo aberto; live **não** implementado nem testado
> (ver `docs/feasibility-matrix.md`). Nada aqui escreve na campanha.

## O que funciona hoje

`aurora-x4-collector snapshot` lê um save `.xml` ou `.xml.gz` e imprime um JSON com:

- versão/build, tempo de jogo, indicador `modified` e extensões;
- caixa do jogador: valor bruto; unidade ainda não confirmada, provavelmente créditos;
- naves do jogador: id, código, classe, macro, setor;
- **receita bruta por nave** na janela de trades retida pelo jogo: vendas, compras, por ware, conferida contra os
  lançamentos de saldo;
- **estações** do jogador: módulos, plano de construção, armazém de construção;
- opcionalmente, a lista de trades no formato do contrato `trade-event`;
- cross-checks contra as estatísticas do próprio jogo.

**Receita bruta não é lucro.** O leitor pode rodar com o jogo aberto: se o save mudar durante a leitura, o
resultado é descartado e a leitura é repetida (`docs/adr/0007-leitura-concorrente-do-save.md`).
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

Concorrência: o leitor abre o arquivo só para leitura e sem lock. Ele copia os bytes para memória em menos de 1 s
e fecha o arquivo antes de parsear. A identidade do arquivo é verificada antes e depois da leitura.
Risco residual no Windows: se o jogo substituir o save por *rename* exatamente nesse instante, o rename do jogo
falha (ADR 0007). Para risco zero, leia uma cópia.

Opções:

- `--trades`: lista de trades;
- `--money-log`: lista de movimentações do log money;
- `--retries`, `--retry-delay-ms`, `--min-stable-ms`;
- `--max-file-mb`, `--max-uncompressed-mb`, `--timeout-s`;
- `--pretty`, `--help`.

Exit codes:

| código | significado |
| --- | --- |
| `0` | ok |
| `2` | uso/caminho |
| `3` | arquivo inválido, limite, ou save alterado durante a leitura |
| `1` | interno |

## Estrutura

```
apps/collector          CLI (snapshot com retentativa)
packages/contracts      contratos versionados: snapshot, trade-event, primitivas int64/centavos/ms
packages/save-reader    leitor XML/GZIP seguro e somente leitura: estabilidade, limite de token, economia, estações
fixtures/               saves SINTÉTICOS que espelham paths reais
docs/                   arquitetura, ADRs, schema observado, contratos, viabilidade, protocolo live, evidências
```

## Documentação

- `docs/architecture.md` — visão, organização, limites de confiança
- `docs/adr/` — decisões 0001–0007
- `docs/save-schema-x4-9.00.md` — paths observados no save real e unidade monetária
- `docs/contracts/` — saída da CLI e contrato de trade incremental (dedup, rollback, lacunas)
- `docs/feasibility-matrix.md` — o que foi verificado, pesquisado, hipótese ou pendente
- `docs/live-test-protocol.md` — teste isolado de Lua Log API / Extra UI API (não executado)
- `docs/evidence/c00-evidence.md`, `docs/evidence/c01-evidence.md` — comandos executados e resultados

## Roadmap

| Ciclo | Escopo | Estado |
| --- | --- | --- |
| C00 | pesquisa, arquitetura, PoC | **homologado** |
| C01 | economia e receita por nave, estações, leitura concorrente segura (coleta de logs proposta para o C02) | **em homologação** |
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
