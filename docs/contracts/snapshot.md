# Saída da CLI — `aurora-x4.cli-result/0.1` e `aurora-x4.snapshot/0.2`

A CLI escreve **um único objeto JSON** em stdout. Nada é gravado em disco.

## Sucesso (exit 0)

Saída gerada pela CLI sobre `fixtures/synthetic-save.xml` (valores sintéticos; `sha256`, `mtime`, `observedAt`
e `durationMs` variam por execução e foram elididos; listas abreviadas):

```json
{
  "schemaVersion": "aurora-x4.cli-result/0.1",
  "ok": true,
  "snapshot": {
    "schemaVersion": "aurora-x4.snapshot/0.2",
    "kind": "snapshot",
    "provenance": {
      "source": "save-file",
      "file": { "basename": "synthetic-save.xml", "sizeBytes": 4319, "sha256": "…", "mtime": "…", "compression": "none", "uncompressedBytes": 4319 },
      "reader": { "name": "@aurora-x4/save-reader", "version": "0.1.0" },
      "observedAt": "…",
      "durationMs": "…"
    },
    "freshness": { "kind": "snapshot", "gameTimeMs": "12345678", "savedAt": "2026-12-11T14:40:00.000Z" },
    "campaign": {
      "gameId": "X4", "version": "900", "build": "634655", "originalVersion": "900", "originalBuild": "634655",
      "gameStart": "x4ep1_gamestart_tutorial", "campaignGuid": "00000000-0000-4000-8000-000000000001",
      "modified": false,
      "extensions": [{ "id": "ego_dlc_split", "version": "900" }, { "id": "ego_dlc_boron", "version": "900" }],
      "extensionHistory": [{ "id": "ego_dlc_split", "version": "900" }, { "id": "ego_dlc_boron", "version": "900" }]
    },
    "player": {
      "money": { "raw": "123456789", "unit": "unknown", "likelyUnit": "credits", "amountCents": null },
      "factionAccount": { "raw": "123456789", "unit": "unknown", "likelyUnit": "credits", "amountCents": null }
    },
    "ships": [
      { "rawId": "[0x25d7f]", "id": "155007", "code": "FIX-001", "class": "ship_m", "macro": "ship_arg_m_miner_solid_01_a_macro", "name": "Aurora Miner 01", "sectorMacro": "cluster_01_sector001_macro" }
    ],
    "fields": {
      "campaign.modified": { "status": "observed", "sourcePath": "savegame/info/game@modified" },
      "player.money": { "status": "observed", "sourcePath": "savegame/info/player@money", "note": "valor bruto; unidade não confirmada na UI do jogo (provável: créditos); amountCents=null" },
      "player.name": { "status": "unsupported", "sourcePath": "savegame/info/player@name", "note": "omitido por privacidade" },
      "trades": { "status": "unsupported", "sourcePath": "savegame/economylog/entries[@type=trade]/log", "note": "path verificado; parser incremental é C01" }
    },
    "crossChecks": [
      { "name": "stats.ships_owned == ships.length", "expected": "4", "actual": "4", "ok": true },
      { "name": "stats.money_player == player.money.raw", "expected": "123456789", "actual": "123456789", "ok": true },
      { "name": "player.factionAccount.raw == player.money.raw", "expected": "123456789", "actual": "123456789", "ok": true }
    ],
    "warnings": []
  }
}
```

### Semântica

- **Nunca há valor inventado.** Ausente no arquivo ⇒ `null` e `fields[x].status = "absent"`. Não extraído por
  esta versão ⇒ `"unsupported"`. Valor com formato inesperado ⇒ `null` + entrada em `warnings`.
- Inteiros de 64 bits e dinheiro: strings decimais. IDs de objeto: uint64 canônico (1..2^64-1).
- **Saldo do jogador (`player.money`, `player.factionAccount`)**: `raw` é o inteiro exato do save. Enquanto a
  unidade não for confirmada na UI do jogo, `unit = "unknown"`, `likelyUnit = "credits"` e `amountCents = null`;
  nenhum consumidor deve tratar `raw` como centavos. Confirmada a unidade, `amountCents` é o valor canônico em
  centavos (créditos ×100 em BigInt). Mudança de forma em relação a `snapshot/0.1` (que rotulava centavos por engano).
- `crossChecks`: comparações com estatísticas do próprio jogo; `ok: null` quando um lado falta.
- Privacidade: caminho completo, nome do jogador e nome do save não são emitidos. Nomes de naves são emitidos
  (dado da campanha, útil para o caso de uso) e ficam locais.

## Erro (exit 2, 3 ou 1)

```json
{ "schemaVersion": "aurora-x4.cli-result/0.1", "ok": false,
  "error": { "code": "GZIP_CORRUPT", "message": "GZIP truncado (fim de arquivo inesperado).", "details": { "truncated": true } } }
```

| exit | códigos |
| --- | --- |
| 2 (entrada) | `USAGE`, `PATH_NOT_AUTHORIZED`, `NOT_FOUND`, `NOT_A_FILE`, `UNSUPPORTED_EXTENSION` |
| 3 (dados/limite) | `FILE_TOO_LARGE`, `DECOMPRESSED_TOO_LARGE`, `GZIP_CORRUPT`, `XML_MALFORMED`, `XML_TRUNCATED`, `XML_DOCTYPE_FORBIDDEN`, `XML_DEPTH_LIMIT`, `NOT_X4_SAVE`, `LIMIT_EXCEEDED`, `TIMEOUT`, `IO_ERROR` |
| 1 (interno) | `INTERNAL` |

Mensagens de erro citam apenas o nome do arquivo, nunca o caminho completo.
