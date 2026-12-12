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
| `player.money` | `savegame/info/player@money` | inteiro; unidade: ver abaixo |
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

**`player@money`: centavos — inferido, não verificado contra a UI.** Evidências: mesmo valor de
`faction[@id=player]/account@amount` e de `stat money_player`; entradas `economylog/entries[@type=money]` do
mesmo sistema de contas batem com preço×quantidade em centavos (ex.: 980 × 5.494 ≈ 5.384.100).
No save real, `money="17493046"` ⇒ **174.930,46 Cr** se a inferência estiver certa.
**Homologação pendente:** o PO compara com o saldo exibido no jogo para esse quicksave.
Enquanto isso o snapshot emite `unitConfidence: "inferred"`.

## Trades no save (insumo do C01, não parseado no C00)

`savegame/economylog/entries[@type=trade]/log`:

```
<log time="29205.477" type="trade" ware="ore" buyer="[0x…]" seller="[0x…]" price="5535" v="980" b="8480" bmax="10000"/>
```

Mapeamento proposto para o contrato `trade-event`: `time`→`gameTimeMs`, `ware`, `buyer`→`buyerId`, `seller`→`sellerId`,
`price`→`unitPriceCents` (verificado), `v`→`quantity` (inferido: 980 = carga típica de minerador M; confirmar no C01).
`b`/`bmax` têm semântica desconhecida (hipótese: estoque do comprador / máximo) e **não** entram no contrato.
Não há identificador de transação: daí a regra de `occurrence` em `docs/contracts/trade-event.md`.

## Desconhecido / não suportado no C00

Estações, módulos, cargas, receita por nave, ordens, tripulação, relações, missões, e todos os grupos `economylog`
exceto a verificação de unidade acima. O snapshot lista esses itens em `fields` com `status: "unsupported"`.
