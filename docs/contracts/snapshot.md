# Saída da CLI — `aurora-x4.cli-result/0.2` e `aurora-x4.snapshot/0.3`

A CLI escreve **um único objeto JSON** em stdout. Nada é gravado em disco.

Mudanças desde `cli-result/0.1` + `snapshot/0.2` (C01, issue #3):

- `attempts` e `retried` em todo resultado: quantas leituras foram feitas e o erro de cada tentativa descartada
  (há retentativa quando o save muda durante a leitura).
- `provenance.stability`: prova de que os bytes lidos são uma versão consistente do arquivo.
- `stations[]` e `economy` (`null` se o save não tem `economylog`). Listas opcionais: `economy.trades`
  (`--trades`) e `economy.moneyEntries` (`--money-log`).
- Códigos de erro novos: `SAVE_CHANGED_DURING_READ` e `SAVE_UNSTABLE`.

Os campos do C00 (`freshness`, `campaign`, `player`, `ships`, `fields`, `crossChecks`, `warnings`) não mudaram de
forma.

## Sucesso (exit 0)

Saída gerada por `snapshot --save fixtures/synthetic-save-c01.xml --min-stable-ms 0 --trades`. Os valores são
sintéticos. `sha256`, `mtime`, `observedAt` e `durationMs` variam por execução e foram elididos. As listas estão
abreviadas, e os campos do C00 estão omitidos (ver o histórico deste arquivo).

```json
{
  "schemaVersion": "aurora-x4.cli-result/0.2",
  "ok": true,
  "attempts": 1,
  "retried": [],
  "snapshot": {
    "schemaVersion": "aurora-x4.snapshot/0.3",
    "provenance": {
      "source": "save-file",
      "file": { "basename": "synthetic-save-c01.xml", "sizeBytes": 7541, "sha256": "…", "mtime": "…", "compression": "none", "uncompressedBytes": 7541 },
      "stability": {
        "verified": true,
        "checks": [
          "caminho == descritor na abertura (tamanho, mtime, id do arquivo, volume)",
          "descritor inalterado após o último byte (tamanho, mtime, ctime)",
          "caminho == descritor após o último byte (tamanho, mtime, id do arquivo, volume)",
          "bytes lidos == tamanho, sem bytes além do fim; arquivo fechado antes do parse"
        ]
      },
      "reader": { "name": "@aurora-x4/save-reader", "version": "0.2.0" },
      "observedAt": "…", "durationMs": "…"
    },
    "stations": [
      {
        "rawId": "[0x2001]", "id": "8193", "code": "FIX-201", "name": "Fixture Factory",
        "macro": "station_gen_factory_base_01_macro", "sectorMacro": "cluster_01_sector001_macro", "state": null,
        "modules": [
          { "class": "controlroom", "macro": "controlroom_gen_01_macro", "count": 1, "underConstruction": 0 },
          { "class": "production", "macro": "prod_gen_energycells_macro", "count": 1, "underConstruction": 0 }
        ],
        "constructionPlan": { "entries": 4, "macros": [{ "macro": "storage_arg_m_solid_01_macro", "count": 2 }] },
        "buildStorage": { "rawId": "[0x2100]", "id": "8448", "account": { "raw": "93822", "unit": "unknown", "likelyUnit": "credits", "amountCents": null } }
      }
    ],
    "economy": {
      "window": { "fromGameTimeMs": "1000500", "toGameTimeMs": "2700000", "retainedTrades": 6, "statTradesExecuted": "9" },
      "ships": [
        {
          "rawId": "[0x1001]", "id": "4097", "kind": "ship_m",
          "sales": { "count": 2, "quantity": "1960", "grossCents": "10808420" },
          "purchases": { "count": 0, "quantity": "0", "grossCents": "0" },
          "netCents": "10808420", "creditedCents": "5384100", "creditedTrades": 1, "creditDiffCents": "20",
          "wares": [{ "ware": "ore", "sold": { "count": 2, "quantity": "1960", "grossCents": "10808420" }, "bought": { "count": 0, "quantity": "0", "grossCents": "0" } }],
          "firstTradeGameTimeMs": "1000500", "lastTradeGameTimeMs": "1500250"
        },
        {
          "rawId": "[0x1002]", "id": "4098", "kind": "ship_m",
          "sales": { "count": 0, "quantity": "0", "grossCents": "0" },
          "purchases": { "count": 0, "quantity": "0", "grossCents": "0" },
          "netCents": "0", "creditedCents": null, "creditedTrades": 0, "creditDiffCents": null, "wares": [],
          "firstTradeGameTimeMs": null, "lastTradeGameTimeMs": null
        }
      ],
      "otherAssets": [
        { "rawId": "[0x2100]", "id": "8448", "kind": "buildstorage", "purchases": { "count": 1, "quantity": "20", "grossCents": "304800" }, "netCents": "-304800", "creditedCents": "-304800", "creditedTrades": 1, "creditDiffCents": "0", "…": "…" }
      ],
      "unattributed": { "count": 1, "grossCents": "500000" },
      "moneyLog": {
        "entries": 15,
        "byType": { "orderqueue_remove": 4, "script_add": 1, "trade": 6, "transfer": 4 },
        "tradeLinks": { "valid": 5, "invalid": 1, "unknownDelta": 1 },
        "playerLastBalanceCents": "25000000", "playerLastBalanceGameTimeMs": "2900000"
      },
      "trades": [
        { "campaignId": "00000000-0000-4000-8000-0000000000c1", "gameTimeMs": "1000500", "ware": "ore", "buyerId": "12289", "sellerId": "4097", "unitPriceCents": "5535", "quantity": "980", "logIndex": 1 }
      ]
    },
    "crossChecks": [
      { "name": "stats.stations_owned == estações operacionais (state != construction)", "expected": "1", "actual": "1", "ok": true, "note": "1 lida(s), 0 em construção; regra observada em 2 saves 9.00: canteiro de obras não entra na stat" },
      { "name": "economy: creditado (log money) ≈ bruto (log trade), |Δ| ≤ 99¢ por trade creditado", "expected": "0", "actual": "0", "ok": true },
      { "name": "economy.moneyLog.tradeLinks.invalid == 0", "expected": "0", "actual": "1", "ok": false },
      { "name": "hipótese créditos: saldo do jogador no log money (centavos) == player.money.raw × 100", "expected": "25000000", "actual": "25000000", "ok": true, "note": "teste da hipótese \"saldo em créditos\"; não altera nenhum valor emitido (unit continua unknown)" },
      { "name": "hipótese créditos: saldo do buildstorage no log money == account.raw × 100", "expected": "1", "actual": "1", "ok": true, "note": "…" }
    ]
  }
}
```

A fixture contém de propósito um `tradeentry="99"` inválido. Por isso o cross-check de vínculos sai `ok: false`.
Nos dois saves reais ele sai `true` (ver `docs/evidence/c01-evidence.md`).

## Semântica

### Geral (C00, sem mudança)

- **Nunca há valor inventado.** O que está ausente no arquivo vira `null`, com `fields[x].status = "absent"`. O que
  esta versão não extrai aparece como `"unsupported"`. Um valor com formato inesperado vira `null`, com uma entrada
  em `warnings`.
- Inteiros de 64 bits e dinheiro são strings decimais. IDs de objeto são uint64 canônicos (1..2^64-1).
- **Saldos** (`player.money`, `player.factionAccount`, `buildStorage.account`) usam
  `{ raw, unit: "unknown", likelyUnit: "credits", amountCents: null }`. Nenhum consumidor pode tratar `raw` como
  centavos. A evidência sobre a unidade está em `docs/save-schema-x4-9.00.md`. A conversão só será ativada por
  decisão da Aurora/PO.
- Privacidade: o caminho completo, o nome do jogador e o nome do save não são emitidos. Nomes de naves e estações
  são emitidos e ficam locais.

### `economy` (C01)

- **É receita bruta, não lucro.** `grossCents = Σ price × quantidade` dos trades **retidos pelo jogo**. Não
  desconta combustível, manutenção, salários nem compras de outras naves.
- **Janela, não histórico completo.** O jogo guarda só parte dos trades. `window` diz o intervalo coberto, e
  `statTradesExecuted` (stat do jogo) mostra quantos trades houve no total. Comparar receitas só faz sentido
  dentro da mesma janela.
- Preços em centavos (verificado contra `wares.xml`). `quantity` é o atributo `v` do trade.
- `economy.ships` tem **uma entrada por nave de `ships`, na mesma ordem**. Uma nave sem trade na janela tem
  contadores `0` e `firstTradeGameTimeMs: null`. `0` quer dizer "sem trade na janela", e não "sem dado".
- `otherAssets` lista os ativos do jogador que não são naves e têm trades (ex.: buildstorage). `unattributed`
  soma os trades em que nenhuma das partes é do jogador.
- `creditedCents` é a soma das variações de saldo no log `money` vinculadas aos trades daquele ativo
  (`tradeentry`), contando só vínculos com **delta conhecido**. O 1º lançamento retido de cada owner não tem
  saldo anterior conhecido: o log é uma janela, e a ausência de lançamento anterior não prova saldo 0. Esse
  lançamento entra em `moneyLog.tradeLinks.unknownDelta` e não é creditado.
- `creditedTrades` conta os trades creditados. `creditDiffCents` é o bruto com sinal **desses mesmos trades**
  (+ venda, − compra) menos `creditedCents`. O jogo trunca o crédito para créditos inteiros, por isso a diferença
  fica em até 99¢ × `creditedTrades`, o que o cross-check confere. O valor é `null` sem vínculo creditado.
- `trades[]` só sai com `--trades` (`includeTrades`). Cada item é um `TradeObservation` (contrato `trade-event`)
  mais `logIndex`, a posição 1-based no grupo de trades do save. O ledger deduplica releituras do mesmo save por
  `eventId`.
- `moneyEntries[]` só sai com `--money-log` (`includeMoneyEntries`). Cada item traz:
  - `logIndex` (1-based) e `gameTimeMs`;
  - `type`, `ownerRawId`, `ownerId`, `ownerKind` (classe se for ativo do jogador; `"player"` é o saldo do
    próprio jogador) e `partnerId`;
  - `balanceAfterCents`: o saldo após o evento (`v`; ausente = 0);
  - `deltaCents`: a variação em relação ao lançamento anterior do mesmo owner. Fica `null` se esse saldo ou o
    anterior estiver malformado;
  - `tradeentry` e `tradeLink` (`valid`/`invalid`, com a mesma contagem de `moneyLog.tradeLinks`; `null` fora
    dos vínculos). Um vínculo é válido quando o trade apontado existe e tem o owner como parte; um delta
    desconhecido não o invalida, só o deixa fora do crédito.

  O 1º saldo de um owner mais a soma dos `deltaCents` seguintes é igual ao seu último saldo, e há teste para isso.
- Os grupos `cargo` e `tradeoffer` e as variantes `condensed` são lidos e descartados. Eles aparecem em `fields`
  como `unsupported`.

### `stations` (C01)

- Estações `component[@class=station][@owner=player]`, em qualquer profundidade.
- `modules` lista os componentes em `connections/connection/component` da estação, agrupados por
  `(class, macro)`. `underConstruction` conta os que têm `state="construction"`.
- `state` é o atributo bruto. `"construction"` indica canteiro de obras, que o jogo não conta em
  `stats.stations_owned`; o cross-check compara essa stat só com as estações operacionais.
- `constructionPlan` resume `construction/sequence/entry@macro` (o plano). Fica `null` sem esse elemento.
- `buildStorage` é o armazém de construção do jogador referenciado por `listeners/listener@listener`. Ele **não**
  fica dentro da estação no XML: é um componente irmão na zona. A conta da estação não tem saldo no save 9.00
  (`stations.account` aparece como `unsupported`).

### `provenance.stability` (C01)

A leitura acontece em duas fases:

1. Os bytes brutos são copiados para memória com o arquivo aberto só para leitura. A identidade do arquivo é
   comparada na abertura e depois do último byte, pelo descritor e pelo caminho. Os campos comparados são tamanho,
   mtime, ctime, id do arquivo e volume. O leitor também confere se há bytes além do fim. O arquivo é fechado.
2. O parse roda sobre essa cópia em memória, sem nenhum handle aberto.

Qualquer diferença descarta os bytes e gera `SAVE_CHANGED_DURING_READ`. Um snapshot emitido sempre tem
`verified: true`. Detalhes e limites estão em `docs/adr/0007-leitura-concorrente-do-save.md`.

## Erro (exit 2, 3 ou 1)

```json
{ "schemaVersion": "aurora-x4.cli-result/0.2", "ok": false, "attempts": 3,
  "retried": [{ "attempt": 1, "error": { "code": "SAVE_UNSTABLE", "message": "…", "details": { "ageMs": 412, "minStableMs": 2000 } } },
              { "attempt": 2, "error": { "code": "SAVE_CHANGED_DURING_READ", "message": "…", "details": { "phase": "leitura", "fields": "…" } } }],
  "error": { "code": "SAVE_CHANGED_DURING_READ", "message": "O save mudou durante a leitura (fim da leitura: descritor: size, mtimeNs, ctimeNs); resultado descartado.", "details": { "phase": "fim da leitura", "fields": "descritor: size, mtimeNs, ctimeNs" } } }
```

| exit | códigos |
| --- | --- |
| 2 (entrada) | `USAGE`, `PATH_NOT_AUTHORIZED`, `NOT_FOUND`, `NOT_A_FILE`, `UNSUPPORTED_EXTENSION` |
| 3 (dados/limite/concorrência) | `FILE_TOO_LARGE`, `DECOMPRESSED_TOO_LARGE`, `GZIP_CORRUPT`, `XML_MALFORMED`, `XML_TRUNCATED`, `XML_DOCTYPE_FORBIDDEN`, `XML_DEPTH_LIMIT`, `NOT_X4_SAVE`, `LIMIT_EXCEEDED`, `TIMEOUT`, `IO_ERROR`, `SAVE_CHANGED_DURING_READ`, `SAVE_UNSTABLE` |
| 1 (interno) | `INTERNAL` |

- `attempts` vale `0` quando o erro acontece antes de qualquer leitura (`USAGE`).
- A CLI só repete a leitura em `SAVE_CHANGED_DURING_READ` e `SAVE_UNSTABLE`: até `--retries` vezes (padrão 2),
  com `--retry-delay-ms` de espera entre as tentativas (padrão 1500).
- `SAVE_UNSTABLE` significa que o arquivo foi modificado há menos de `--min-stable-ms` (padrão 2000 na CLI; `0`
  desliga). Na biblioteca, o padrão é 0.
- Mensagens de erro citam apenas o nome do arquivo, nunca o caminho completo.
