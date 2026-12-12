# ADR 0003 — Contratos versionados, proveniência e freshness

- **Status:** proposto (C00) · **Data:** 2026-12-12

## Decisão
- Todo payload tem `schemaVersion` com nome e versão (`aurora-x4.snapshot/0.1`, `aurora-x4.trade-event/0.1`,
  `aurora-x4.cli-result/0.1`). Mudança incompatível ⇒ nova versão; consumidores recusam versão desconhecida.
- **Int64 e dinheiro como string decimal.** IDs de 64 bits nunca viram `Number`; dinheiro sempre centavos inteiros.
- **Tempo de jogo em ms inteiros** (`gameTimeMs`), convertido do texto decimal sem float.
- **Proveniência obrigatória:** fonte, arquivo (basename, tamanho, sha256, mtime, compressão), leitor/versão,
  `observedAt`, duração. Caminho completo nunca é emitido.
- **Freshness explícita:** `gameTimeMs` + `savedAt` no snapshot; `gameTimeMs` + `observedAt` em eventos live.
- **Snapshot e live separados**: tipos distintos (`kind`), nunca no mesmo objeto.
- **Desconhecido é explícito:** `null` + `fields[x].status ∈ {observed, absent, unsupported}`; nada é preenchido
  por suposição. Unidades com confiança (`unitConfidence: verified|inferred`).
- Lacunas e histórico limitado são registrados (`Gap`), não escondidos.

## Consequências
Contratos vivem em `packages/contracts` com validação runtime e testes; especificação em `docs/contracts/`.
