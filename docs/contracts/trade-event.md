# Contrato `aurora-x4.trade-event/0.1` — trade incremental

**Status:** especificação + implementação de referência (`packages/contracts/src/trade.ts`, testada).
Coleta real é C01 (save) e C02 (live). Nenhum dado live foi coletado no C00.

## Campos

| Campo | Tipo | Regra |
| --- | --- | --- |
| `schemaVersion` | `"aurora-x4.trade-event/0.1"` | muda a cada quebra de contrato |
| `eventId` | hex sha256 | `sha256(schemaVersion ␟ tuplo canônico ␟ occurrence)`; independe de fonte e sessão |
| `campaignId` | string | `savegame/info/game@guid` |
| `sessionId` | string | linhagem de jogo contínuo; nova a cada carregamento de save; **pertence a uma única campanha** |
| `gameTimeMs` | int64 string | `gameTime` em **ms inteiros** (string decimal, sem float) |
| `ware` | string | id do ware (`ore`, `energycells`, …) |
| `buyerId`, `sellerId` | uint64 string \| null | id de objeto **sem sinal**, decimal canônico em 1..2^64-1 (`isUInt64IdString`); `null` quando a fonte não nomeia objeto (Extra UI API devolve `0`). Zero, negativos, zeros à esquerda, valores ≥ 2^64 e números JS são recusados |
| `unitPriceCents` | int64 string | preço **unitário** em centavos, inteiro |
| `quantity` | int64 string | unidades, > 0 |
| `occurrence` | inteiro ≥ 0 | índice entre tuplos idênticos no mesmo instante, dentro de uma leitura |
| `source` | `save-economylog` \| `extra-ui-api-tradelog` | |
| `observedAt` | ISO 8601 | relógio de parede do coletor |

Desvio consciente da issue: o campo `gameTime` virou `gameTimeMs` para explicitar unidade e evitar ponto flutuante.

### Por que strings

- IDs X4 são 64 bits; `Number` perde precisão acima de 2^53. O save escreve `[0x25d7f]`; a Extra UI API entrega
  `ConvertStringTo64Bit` como número Lua (double). O normalizador recusa números não-seguros em vez de adivinhar.
- Dinheiro só em centavos inteiros. Nenhuma conversão para Cr acontece no pipeline; formatação é da camada de UI.
- Tempo: `"29205.477"` vira `"29205477"` dígito a dígito; doubles do Lua são arredondados ao ms.

## Deduplicação

**Tuplo canônico:** `campaignId, gameTimeMs, ware, buyerId, sellerId, unitPriceCents, quantity`.

Nenhuma fonte fornece id de transação. Dois trades idênticos no mesmo milissegundo são **dois eventos**:
dentro de uma leitura, tuplos idênticos recebem `occurrence` 0, 1, 2… na ordem da fonte.

**Janela:** cada leitura incremental começa no último `gameTimeMs` **completamente visto, inclusive**.
Assim o grupo inteiro daquele instante é relido e recebe a mesma numeração; eventos já vistos têm o mesmo
`eventId` e são descartados como duplicata.
Premissa a verificar no C02: o jogo não registra novos trades com o mesmo `gameTimeMs` depois que uma leitura
do Lua já observou esse instante (UI Lua é single-thread e o tempo de jogo avança entre frames). Se falhar,
a janela recua um frame e a dedup continua correta para o grupo completo.

**Fontes cruzadas:** como o id independe de `source`, o mesmo trade visto no save e no live colapsa num só evento.

## Rollback ao recarregar save

1. O coletor detecta carregamento quando o `gameTime` da fonte retrocede, ou por sinal explícito do adaptador.
   O rollback é sempre **por campanha**: `reload(campaignId, novaSessão, instante)`.
2. Abre nova `sessionId` (vinculada à campanha). Tudo **da mesma campanha** com `gameTimeMs > instante carregado`
   em sessões anteriores vira `superseded`; eventos de outras campanhas nunca são tocados. Uma sessão já vinculada a
   outra campanha, ou um lote que misture campanhas, é recusado com erro
   (mantido para auditoria, fora dos agregados) e uma lacuna `reason: "reload"` é registrada.
3. **Fronteira exata (C01):** um evento com `gameTimeMs` **igual** ao instante carregado faz parte do save carregado
   e continua ativo; só `t > instante` vira superseded. Reingerir o save carregado reconcilia por `eventId`: os
   eventos até o corte contam como duplicatas, e nada é adicionado nem revivido.
4. **Sessões antigas (C01):** `reload` marca todas as outras sessões daquela campanha como antigas. A ingestão
   de uma delas, mesmo com lote vazio, é recusada com `LedgerError` código `STALE_SESSION` e não altera o ledger.
   Os outros erros tipados são `CAMPAIGN_MISMATCH` (sessão já vinculada a outra campanha) e `MIXED_CAMPAIGNS`
   (lote com mais de uma campanha). Sessões de outras campanhas não são afetadas.
5. **Linhagem persistida (C02.1, revisão do PR #6; API aditiva, `trade-event/0.1` inalterado):**
   - `declareSession(sessão, campanha)` registra a sessão antes de qualquer trade (linha `session start`), com as
     mesmas recusas da ingestão. Assim, uma sessão sem trades também é marcada como antiga por um `reload` posterior.
   - `lineage()` exporta `{ sessionId, campaignId, stale }` de cada sessão vista.
   - `restoreLineage(entradas)` as mescla num ledger de outro processo. Uma contradição, com o ledger ou dentro da
     própria lista, dá `CAMPAIGN_MISMATCH` e nada é mesclado. A staleness só cresce: `stale: false` nunca reabilita
     uma sessão substituída.
   - `statusOf(eventId)` devolve `active`, `superseded` ou `null`.

   Testes: `packages/contracts/test/ledger-lineage.test.ts`.
6. Trades novos da nova linha do tempo entram normalmente. Um tuplo **idêntico** a um superseded (mesmo instante,
   mesmos campos) é indistinguível e é "revivido" sob a nova sessão — decisão deliberada, testada.

## Histórico limitado e lacunas

O jogo mantém histórico limitado (a Extra UI API documenta que trades antigos saem do log e que um load descarta
parte deles). O coletor:

- não assume completude: registra `Gap { campaignId, sessionId, fromGameTimeMs, toGameTimeMs, reason: "history-truncated" }` quando o
  trade mais antigo disponível é posterior ao último visto;
- mantém cópia própria (persistência é C03).

## Snapshot × live

Dados de snapshot (`aurora-x4.snapshot/0.3`) e eventos live nunca dividem o mesmo objeto. Trades extraídos de um
save são `source: "save-economylog"`; a freshness do snapshot é o `gameTimeMs` do save, a de um evento live é o
próprio `gameTimeMs` + `observedAt`.

## Testes

`packages/contracts/test/trade.test.ts`: idênticos no mesmo instante, determinismo entre fontes/sessões,
sensibilidade a cada campo, janelas sobrepostas, rollback/superseded/lacuna/revival, validação de tipos.
`packages/contracts/test/regressions-c00-review.test.ts` (revisão do PR #2): IDs uint64 (0, negativo, 2^63, 2^64-1,
estouro, números JS inseguros), concordância normalizador × validador, rollback isolado entre duas campanhas,
sessão/lote de campanha única, conversão créditos→centavos com limites de int64.
`packages/contracts/test/regressions-c01.test.ts` (pendências da homologação do C00):

- limites uint64 em `buyerId` **e** `sellerId`, inclusive `null` explícito. O helper do teste antigo usava `??` e
  trocava `sellerId: null` pelo valor padrão; foi corrigido para `'sellerId' in ids`;
- fronteira exata do corte e reconciliação por reingestão;
- `STALE_SESSION` e códigos tipados.

`packages/save-reader/test/economy.test.ts`: ler o mesmo save duas vezes não duplica eventos no ledger.
