# Schema observado — save X4: Foundations 9.00

Paths **observados** em um save real, inspecionado em 2026-12-12, somente leitura e sobre uma cópia
(o original nunca foi aberto pelo leitor; hash conferido antes e depois — ver `docs/evidence/c00-evidence.md`).
Nada aqui foi tirado de memória ou de wiki: cada path abaixo apareceu no arquivo.

| Item | Valor observado |
| --- | --- |
| Jogo | X4: Foundations 9.00, Steam (buildid Steam 27093066), extensões: apenas DLCs oficiais `ego_dlc_*` |
| Save | `quicksave.xml.gz`, 68.136.814 bytes compactado, 558.675.100 bytes XML |
| `info/game` | `version="900" build="634655" modified="0" original="900" originalbuild="634655"` |

Nenhum dado pessoal (nome do jogador, nome do save, GUID da campanha, nomes de naves) é reproduzido neste repositório.

## Estrutura de topo (contagens reais)

```
savegame
├── info                         1   metadados (lido no C00)
│   ├── save        @name @date
│   ├── game        @id @version @build @modified @time @code @original @originalbuild @start @seed @guid
│   ├── player      @name @location @money
│   └── patches/patch, patches/history/patch   @extension @version @name
├── universe                     1
│   ├── factions/faction       132   faction[@id=player]/account @id @amount
│   ├── jobs/job              1182
│   ├── component (galaxy)      1   árvore galaxy → cluster → sector → zone → ship/station ...
│   └── ...
├── economylog                   1
│   ├── removed/object         146
│   └── entries                  7   @type ∈ {cargo, tradeoffer, trade, money} (+ variantes @condensed)
│       └── log          1.845.500   (todos os grupos)
├── stats/stat                 103   @id @value
├── log/entry                  959
├── messages, tickercache, script, md, missions, aidirector, operations, fleetmanager, ventures, notifications, ui
└── signature
```

## Paths usados pelo leitor do C00

| Campo do snapshot | Path | Observação |
| --- | --- | --- |
| `campaign.version/build/originalVersion/originalBuild/gameStart/gameId` | `savegame/info/game@…` | strings brutas |
| `campaign.campaignGuid` | `savegame/info/game@guid` | estável por campanha; usado como `campaignId` |
| `campaign.modified` | `savegame/info/game@modified` | `"0"`→false, `"1"`→true, outro→null+aviso, ausente→null |
| `freshness.gameTimeMs` | `savegame/info/game@time` | segundos decimais → ms inteiros, sem float |
| `freshness.savedAt` | `savegame/info/save@date` | Unix seconds; bateu com o mtime do arquivo (8 s de diferença) |
| `campaign.extensions` / `extensionHistory` | `savegame/info/patches/patch`, `…/history/patch` | |
| `player.money` | `savegame/info/player@money` | inteiro bruto; unidade não confirmada (ver abaixo) |
| `player.factionAccount` | `universe/factions/faction[@id=player]/account@amount` | igual a `player@money` no save real |
| `ships[]` | `universe//component[@owner=player][@class=ship_xs|s|m|l|xl]` | qualquer profundidade (inclui naves atracadas) |
| `ships[].sectorMacro` | `component[@class=sector]@macro` mais próximo acima da nave | |
| cross-check | `savegame/stats/stat[@id=ships_owned|money_player]` | estatísticas do próprio jogo |

Atributos de `component` de nave observados: `class macro connection name code owner knownto variation spawntime thruster id`
(+ campos de combate e drones). IDs no formato `[0x25d7f]` (hex, convertido para decimal sem sinal).

No save real: 12 naves do jogador (8 `ship_m`, 3 `ship_s`, 1 `ship_l`) — **igual** a `stat ships_owned=12`.
Também há 1 `component[@class=station][@owner=player]` enquanto `stat stations_owned=0` e
`station_modules_constructed=8`: indício de estação em construção. Estações não são extraídas no C00.

## Unidade monetária

**Preços do `economylog`: centavos — verificado.** Comparação com `libraries/wares.xml` extraído (somente leitura)
de `08.cat/08.dat` da instalação 9.00 (MD5 do recorte = MD5 do catálogo, `c0b55e7f921ace8efdc97ea6900d126f`):

| ware | `wares.xml` min–max (Cr) | `economylog` trade price min–max | razão |
| --- | --- | --- | --- |
| energycells | 10–22 | 1000–2420 | ×100 |
| ore | 43–58 | 4305–6380 | ×100 |
| silicon | 111–150 | 11100–16500 | ×100 |
| claytronics | 1734–2346 | 173400–234600 | ×100 |

Coerente com a Extra UI API, cujo autor documenta `price` em centavos no `GetEconomyTradeLog`.

**`player@money` / `account@amount`: unidade NÃO confirmada — provavelmente créditos.**

> Correção (revisão de homologação, PR #2): a versão anterior deste documento inferiu **centavos**. Estava errado.
> Preço de trade em centavos não prova a unidade do saldo.

Evidências atuais, todas apontando para **créditos**:

1. **Estatística do próprio save**: o `economylog` retém um subconjunto dos trades do jogador, com preço em
   centavos verificado. Se `stat trade_value` também fosse centavos, esse subconjunto valeria dezenas de vezes
   **mais** que o total — impossível. Em créditos, fica abaixo do total, como deve ser:

   | quicksave | trades retidos / `trades_executed` | Σ `price × v` retido | `stat trade_value` | leitura em Cr | leitura em centavos |
   | --- | --- | --- | --- | --- | --- |
   | 1º (game time 116.882 s) | 675 / 711 | 3.432.890.040 ¢ = 34.328.900 Cr | 36.282.319 | retido = 94,6% do total ✔ | retido = 94× o total ✘ |
   | 2º (game time 119.601 s) | 718 / 762 | 3.542.054.200 ¢ = 35.420.542 Cr (700 trades com naves) | 45.439.947 | retido = 77,9% do total ✔ | retido = 78× o total ✘ |

   Logo `trade_value` está em **créditos**. Isso prova a unidade de `trade_value`, não a de `money_player`: que
   `money_player` (mesmo bloco `stats`, igual a `player@money` e `account@amount`) use a mesma unidade é
   **inferência**. A proporção exata não é usada como prova (no 2º save há estação e 18 trades fora das naves).
2. **Aurora** (revisão do PR #2): em uma cópia anterior da campanha, `player@money = account@amount =
   money_player = 25005109`, com capturas de tela próximas mostrando caixa na faixa de 23–26 milhões de Cr.

Nos quicksaves inspecionados, `money="17493046"` e `money="18145258"` ⇒ provavelmente **17,5 e 18,1 milhões de Cr**.
**Ainda não há comparação com a UI do mesmo save**, por isso o snapshot emite
`{ raw, unit: "unknown", likelyUnit: "credits", amountCents: null }` e nada a jusante pode tratar `raw` como
centavos. Quando o PO confirmar a UI de um save inspecionado, `PLAYER_MONEY_UNIT` passa a `'credits'` e
`amountCents = raw × 100` via BigInt (`creditsToCents`, com verificação de estouro de int64).

## Trades no save (insumo do C01, não parseado no C00)

`savegame/economylog/entries[@type=trade]/log`:

```
<log time="29205.477" type="trade" ware="ore" buyer="[0x…]" seller="[0x…]" price="5535" v="980" b="8480" bmax="10000"/>
```

Mapeamento proposto para o contrato `trade-event`: `time`→`gameTimeMs`, `ware`, `buyer`→`buyerId`, `seller`→`sellerId`,
`price`→`unitPriceCents` (verificado), `v`→`quantity` (coerente: Σ `price × v` dos trades retidos fica abaixo de
`stat trade_value` em créditos nos dois quicksaves; confirmar no C01).
`b`/`bmax` têm semântica desconhecida (hipótese: estoque do comprador / máximo) e **não** entram no contrato.
Não há identificador de transação: daí a regra de `occurrence` em `docs/contracts/trade-event.md`.

## Desconhecido / não suportado no C00

Estações, módulos, cargas, receita por nave, ordens, tripulação, relações, missões, e todos os grupos `economylog`
exceto a verificação de unidade acima. O snapshot lista esses itens em `fields` com `status: "unsupported"`.
