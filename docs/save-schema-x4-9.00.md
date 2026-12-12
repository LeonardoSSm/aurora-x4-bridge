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

## Paths usados pelo leitor (C00; os do C01 estão nas seções seguintes)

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
Também há 1 `component[@class=station][@owner=player]` com `stat stations_owned=0`. No C01 confirmou-se que é um
canteiro de obras (`state="construction"`; ver "Estações" abaixo).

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

## Economia (`economylog`) — usada no C01

Inspeção de 2026-12-12 sobre duas cópias de quicksaves da mesma campanha (1º e 2º save; 2º mais recente). Os
números abaixo vêm do 2º save, com o 1º entre parênteses quando difere.

| grupo `entries@type` | entradas `log` | uso no C01 |
| --- | --- | --- |
| `trade` | 718 (675) | lido: `economy.trades`, receita por ativo |
| `money` | 2.201 (2.083), mais 3 `condensed` | lido: saldo após o evento, vínculo com trades |
| `cargo` | 912.635, mais 23.409 `condensed` | lido e descartado (`unsupported`) |
| `tradeoffer` | 752.509, mais 22.909 `condensed` | lido e descartado (`unsupported`) |

Também existe `economylog/removed/object` (objetos destruídos), que não é usado.

### `entries[@type=trade]/log`

```
<log time="29205.477" type="trade" ware="ore" buyer="[0x…]" seller="[0x…]" price="5535" v="980" b="8480" bmax="10000"/>
```

| atributo | significado | status |
| --- | --- | --- |
| `time` | tempo de jogo em segundos decimais (→ `gameTimeMs`) | verificado |
| `price` | preço unitário em **centavos** | verificado (wares.xml ×100) |
| `v` | quantidade | verificado (as variações de saldo do log `money` = `price × v`) |
| `buyer`, `seller` | ids de objeto `[0x…]` | verificado |
| `b`, `bmax` | desconhecido (hipótese: estoque do comprador / máximo) | não usado |

No 2º save, 700 trades têm uma nave do jogador como vendedora e 18 têm o buildstorage do jogador como comprador.

### `entries[@type=money]/log`

```
<log time="…" type="trade" owner="[0x…]" v="…" partner="[0x…]" tradeentry="17"/>
```

| atributo | significado | status |
| --- | --- | --- |
| `owner` | objeto cuja conta mudou (nave, buildstorage ou a entidade do jogador, `component[@class=player]`) | verificado |
| `v` | **saldo do owner após o evento**, em centavos truncados a créditos inteiros; ausente = 0 | verificado (abaixo) |
| `type` | `trade`, `orderqueue_remove`, `transfer`, `script_add` (únicos observados) | observado |
| `tradeentry` | índice **1-based** no grupo `trade` | verificado: 718/718 (675/675) |

Verificação de `v`. A variação do saldo do owner (`v` atual − `v` anterior do mesmo owner) é igual a `price × v`
do trade vinculado, de forma exata ou truncada para baixo ao crédito inteiro:

| save | exata | truncada | outras |
| --- | --- | --- | --- |
| 2º | 199 | 519 | 0 |
| 1º | 181 | 494 | 0 |

Daí a tolerância de 99¢ por trade no cross-check `creditado ≈ bruto`. O 1º lançamento retido de cada owner não
tem saldo anterior conhecido (o log é uma janela) e não é creditado: 7 vínculos em cada save.

Alguns saldos de naves (`account@amount`) existem, mas o id da conta se repete entre naves, provavelmente
espelhando a conta do jogador. Por isso não são usados.

## Estações — usadas no C01

```
component[@class=station][@owner=player]  @id @code @name @macro @state
├── construction/sequence/entry @macro          plano (5 entradas no 2º save; 1 no 1º)
├── listeners/listener @listener                → id do buildstorage do jogador
├── account @id @own                            sem amount: a estação não tem saldo próprio no save
└── connections/connection/component @class @macro @state     módulos
```

- **2º save:** 9 módulos (controlroom 1, dockarea 1, production 1 com `state="construction"`, storage 3,
  navcontext 3). A estação não tem `@state`, e `stat stations_owned = 1`.
- **1º save:** a estação tem `state="construction"` e 2 módulos (controlroom, dockarea), todos em construção, com
  `stat stations_owned = 0`. Conclusão em 2 observações: **canteiro de obras não entra na stat**.
- O **buildstorage** (`component[@class=buildstorage][@owner=player]`) não fica dentro da estação: é um componente
  irmão na mesma zona. Ele é referenciado por `listeners/listener@listener` da estação (e por 176 `@component` de
  conexões dos módulos). Sua `account@amount` existe (`own="1"`).

## Unidade do saldo — evidência interna nova (C01)

As duas medições abaixo são independentes de `player@money`:

1. **`price` está em centavos** (wares.xml ×100).
2. **O `v` do log `money` está na mesma unidade** (variações = `price × v` do trade vinculado).

Cruzando com o saldo:

| save | último `v` da entidade do jogador no log `money` | `player@money` | relação |
| --- | --- | --- | --- |
| 1º | 1.749.304.600 | 17.493.046 | exatamente ×100 |
| 2º | 1.814.525.800 | 18.145.258 | exatamente ×100 |

O mesmo vale para o buildstorage: o último `v` dele é igual a `account@amount` × 100.

Isso **sustenta fortemente** que `player@money` e `account@amount` estão em **créditos**. A cadeia depende de uma
premissa: o último lançamento do log `money` reflete o saldo no momento do save, sem movimentação posterior. Ela
valeu nos dois saves.

Mesmo assim, conforme a instrução do ciclo ("sem conversões monetárias não confirmadas"), o leitor continua
emitindo `unit: "unknown"` e `amountCents: null`. Os dois cross-checks `hipótese créditos: …` só registram a
evidência. **A decisão de ativar `amountCents` é da Aurora/PO.**

## Desconhecido / não suportado no C01

Estes itens aparecem em `fields` com `status: "unsupported"`:

- carga das naves, ordens, tripulação, relações, missões;
- grupos `cargo` e `tradeoffer`;
- `b`/`bmax` dos trades;
- saldo da estação;
- ware produzido por módulo (não é deduzido do nome do macro);
- lucro (só receita bruta).
