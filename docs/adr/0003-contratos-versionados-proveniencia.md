# ADR 0003 — Contratos versionados, proveniência e freshness

- **Status:** proposto (C00) · **Data:** 2026-12-12

## Decisão
- Todo payload tem `schemaVersion` com nome e versão (`aurora-x4.snapshot/0.2`, `aurora-x4.trade-event/0.1`,
  `aurora-x4.cli-result/0.1`). Mudança incompatível ⇒ nova versão; consumidores recusam versão desconhecida.
- **Int64 e dinheiro como string decimal.** IDs de objeto são **uint64** canônicos (1..2^64-1, validador próprio);
  valores monetários são **int64 com sinal**. Nada disso vira `Number`. Valor canônico de dinheiro é sempre centavos
  inteiros, **mas só existe quando a unidade da fonte está confirmada**; caso contrário emite-se o `raw` exato com
  `unit: "unknown"` e `amountCents: null`.
- **Tempo de jogo em ms inteiros** (`gameTimeMs`), convertido do texto decimal sem float.
- **Proveniência obrigatória:** fonte, arquivo (basename, tamanho, sha256, mtime, compressão), leitor/versão,
  `observedAt`, duração. Caminho completo nunca é emitido.
- **Freshness explícita:** `gameTimeMs` + `savedAt` no snapshot; `gameTimeMs` + `observedAt` em eventos live.
- **Snapshot e live separados**: tipos distintos (`kind`), nunca no mesmo objeto.
- **Desconhecido é explícito:** `null` + `fields[x].status ∈ {observed, absent, unsupported}`; nada é preenchido
  por suposição. Unidade não confirmada é `unknown`, nunca um palpite rotulado como canônico (correção da revisão do PR #2).
- Lacunas e histórico limitado são registrados (`Gap`), não escondidos.

## Consequências
Contratos vivem em `packages/contracts` com validação runtime e testes; especificação em `docs/contracts/`.
