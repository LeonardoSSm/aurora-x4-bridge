# Evidências do C00

Executor: Helena (Claude Code). Data: 2026-12-12. Máquina: Windows 11 Pro, Node v24.14.0, pnpm 9.15.9.
Dados pessoais (caminhos, Steam ID, nome do jogador, GUID da campanha, nomes de naves) foram omitidos.

> **Ciclo de correção (revisão de homologação da Aurora no PR #2).** As §§1 e 3 descrevem o commit original
> `1759742`; a §6 descreve a correção dos três bloqueadores P1 e a §7 o CI. Onde a §3 dizia "centavos —
> inferido", leia a §6.1: a inferência estava errada e o saldo agora é emitido bruto, com unidade desconhecida.

## 1. Verificações do repositório

Instalação limpa (sem `node_modules`/`dist`) e pipeline completo:

```text
$ pnpm install --frozen-lockfile && pnpm check
> eslint .                          → 0 problemas
> tsc -p tsconfig.json --noEmit     → 0 erros
> vitest run                        → Test Files 5 passed (5) · Tests 52 passed (52)
> tsc -b tsconfig.build.json        → ok
exit=0
```

`vitest run` repetido 4× seguidas: 52/52 em todas (sem flakiness nos testes de memória/tempo).

| Requisito de teste da issue | Teste |
| --- | --- |
| XML e GZIP equivalentes | `reader.test.ts` › "XML e GZIP produzem o mesmo snapshot" (+ save real, §3) |
| truncados / corrompidos | GZIP truncado, GZIP com bytes corrompidos, XML truncado (puro e dentro de GZIP íntegro), vazio, malformado |
| ausência de campos | "campos ausentes viram null/absent"; "valores inesperados geram aviso e null" |
| arquivos grandes: memória/tamanho/tempo | 85 MB sintéticos com heap **retido** < 16 MB (GC forçado por amostra); `FILE_TOO_LARGE`; bomba de descompressão; `TIMEOUT`; profundidade; nº de naves |
| XML sem DTD/entidades externas | XXE (sem vazar o arquivo referenciado), billion laughs, entidade não declarada |
| caminhos explicitamente autorizados | dentro/fora da raiz, `..`, extensão, diretório, inexistente, vazio, symlink para fora (executado, não pulado) |
| ausência de escrita no save | hash+tamanho+mtime iguais após leitura de arquivo `chmod 444`; guarda estática `no-write.test.ts`; regra ESLint |

### Mutações (o teste falha quando deveria)

| Mutação temporária | Resultado |
| --- | --- |
| reter cada chunk decodificado em memória | teste de memória falhou: 78,96 MB retidos > 16 MB |
| remover a recusa de `<!DOCTYPE>` | XXE e billion laughs falharam (`XML_MALFORMED` em vez de `XML_DOCTYPE_FORBIDDEN`) — o saxes ainda recusa: defesa em profundidade |
| snippet com `fs.writeFileSync` e `child_process` em `src/` | ESLint: 2 erros (`no-restricted-properties`, `no-restricted-imports`) |

Arquivo restaurado e conferido idêntico após cada mutação.

## 2. Ambiente do jogo (somente leitura)

| Item | Observado |
| --- | --- |
| Instalação | X4: Foundations, Steam, `version.dat` = `900`, `appmanifest_392160.acf` buildid `27093066` |
| Extensões instaladas | `ego_dlc_boron`, `ego_dlc_pirate`, `ego_dlc_split`, `ego_dlc_terran`, `ego_dlc_timelines` |
| Workshop / extensões de usuário | nenhuma |
| Processo do jogo durante os testes | não estava em execução |

`libraries/wares.xml` extraído de `08.cat/08.dat` por offset (sem ferramenta externa, sem escrita na instalação):
MD5 do recorte = MD5 do catálogo (`c0b55e7f921ace8efdc97ea6900d126f`). Usado só para verificar a unidade de preço.

## 3. PoC sobre save real autorizado

Procedimento: hash SHA-256 do original → cópia para pasta temporária fora do repositório → leitura **apenas da cópia**
→ hash do original novamente ao final.

| Medida | Valor |
| --- | --- |
| SHA-256 do original antes | `F738864AB84B07E076B895119F7511A80E7943F308FEFB77431FD0EA56F98C6E` |
| SHA-256 do original depois | `F738864AB84B07E076B895119F7511A80E7943F308FEFB77431FD0EA56F98C6E` (idêntico; mtime e tamanho inalterados) |
| Arquivo | `quicksave.xml.gz`, 68.136.814 bytes → 558.675.100 bytes XML |
| Tempo (`.xml.gz`) | 7,3–8,5 s |
| Tempo (`.xml` descompactado) | 7,7 s |
| RSS máximo do processo | 152 MB (gz) / 275 MB (xml), heap sem limite |
| Com `--max-old-space-size=48` | **concluiu** em ambos (gz 8,5 s / RSS 101 MB; xml 17,9 s / RSS 213 MB) |
| Snapshot `.xml` vs `.xml.gz` | idênticos (exceto proveniência do arquivo) |

Saída (redigida):

```json
{
  "freshness": { "kind": "snapshot", "gameTimeMs": "116882812", "savedAt": "2026-12-12T17:16:40.000Z" },
  "campaign": { "gameId": "X4", "version": "900", "build": "634655", "originalVersion": "900", "originalBuild": "634655",
                "gameStart": "x4ep1_gamestart_tutorial", "campaignGuid": "<redacted>", "modified": false,
                "extensions": ["ego_dlc_split", "ego_dlc_pirate", "ego_dlc_timelines", "ego_dlc_terran", "ego_dlc_boron"] },
  "player": { "money": { "amountCents": "17493046", "unit": "cents", "unitConfidence": "inferred" },
              "factionAccount": { "amountCents": "17493046", "unit": "cents", "unitConfidence": "inferred" } },
  "ships": "12 naves: 8 ship_m (inclui mineradoras ship_arg_m_miner_solid_01_a_macro), 3 ship_s, 1 ship_l",
  "crossChecks": [
    { "name": "stats.ships_owned == ships.length", "expected": "12", "actual": "12", "ok": true },
    { "name": "stats.money_player == player.money", "expected": "17493046", "actual": "17493046", "ok": true },
    { "name": "player.factionAccount == player.money", "expected": "17493046", "actual": "17493046", "ok": true }
  ],
  "warnings": []
}
```

(`extensions` resumido para ids. O bloco `player` acima é a saída do `snapshot/0.1`, com o rótulo "cents" **errado**; ver §6.1.) `savedAt` (14:16:40 BRT) bate com o mtime do arquivo (14:16:48 BRT).

## 4. Pesquisa de integração live

Páginas oficiais lidas em 2026-12-12 (resumo e versões em `docs/feasibility-matrix.md`):
Extra UI API 1.05 (Nexus 2602), Lua Log API 1.01 (Nexus 2473), X4 Log Watcher 0.9.0 (Nexus 1669),
Supply Chain View 0.6.0 (Nexus 2371), X4 AI Assistant Toolkit 4.1.0 (Nexus 2186).
**Nada foi baixado ou instalado.** Execução live: não realizada — ver `docs/live-test-protocol.md`.

## 5. Não verificado / pendente

| Item | Por quê | Como fechar |
| --- | --- | --- |
| Unidade de `player@money` | evidência aponta créditos (§6.1), sem comparação com a UI do mesmo save | PO compara `raw` com o saldo exibido no jogo para um save inspecionado |
| Qualquer comportamento live | exige instalar mods / mudar Protected UI Mode | protocolo isolado com autorização do PO |
| Efeito em `modified` | idem | protocolo T2–T5 |
| Semântica de `v`, `b`, `bmax` no `economylog` | fora do escopo do C00 | C01 |
| Dependência de mods de terceiros por API (licença) | permissões não tratam do uso como dependência (ADR 0006 §6) | confirmação escrita do autor antes do C02 |
| Alteração concorrente do save durante a leitura | não detectada (o jogo pode regravar o quicksave a qualquer momento, ver §6.4) | C01: stat/hash antes e depois, rejeitar ou repetir |
| Limite de tamanho de token XML | saxes acumula o atributo/texto corrente; memória não é O(profundidade + naves) absoluto | C01 |

## 6. Correção dos bloqueadores da revisão (PR #2)

Cada bloqueador foi **reproduzido com teste falhando antes da correção** (19 testes novos falharam no código
`1759742`), depois corrigido. Testes: `packages/contracts/test/regressions-c00-review.test.ts` e
`packages/save-reader/test/regressions-c00-review.test.ts`.

### 6.1 P1 — unidade do saldo

- Antes: `#money` rotulava o valor bruto como `{ amountCents, unit: "cents", unitConfidence: "inferred" }`.
- Agora (`aurora-x4.snapshot/0.2`): `{ raw, unit: "unknown", likelyUnit: "credits", amountCents: null }`, nota no
  `fields`, cross-checks comparam `raw` com `raw`. Conversão `creditsToCents` (BigInt ×100, recusa estouro de
  int64) existe e está testada, **mas não é aplicada** até a confirmação (`PLAYER_MONEY_UNIT = 'unknown'`).
- Nova evidência real (ordem de grandeza de `stat trade_value` em 2 quicksaves) em `docs/save-schema-x4-9.00.md`.
- Corrigidos: contrato, extrator, testes antigos, `docs/contracts/snapshot.md` (saída regenerada pela CLI),
  schema, matriz, README, ADR 0003.

### 6.2 P1 — rollback entre campanhas

- Antes: `reload(sessão, instante)` invalidava eventos de **qualquer** campanha após o instante.
- Agora: `reload(campaignId, sessão, instante)` só toca a campanha indicada; `Gap` tem `campaignId`; uma sessão
  fica vinculada a uma campanha (reuso em outra campanha → erro); lote de ingestão com campanhas misturadas → erro.
- Teste: campanhas A e B intercaladas; recarregar A em 1500 invalida só `A@3000`; B intacta.

### 6.3 P1 — IDs contraditórios

- Antes: `normalizeX4Id` produzia uint64, mas `validateTradeEvent` exigia int64 com sinal (recusava 2^63..2^64-1 e
  aceitava "0" e negativos).
- Agora: `isUInt64IdString` (decimal canônico, 1..2^64-1) para `buyerId`/`sellerId`; dinheiro continua int64.
- Testes: 0, -1, 2^63, 2^64-1, 2^64, zeros à esquerda, número JS, `2^53+2`; id máximo normalizado passa no ledger e
  no validador.

### 6.4 Comentários do Codex e complementos

- `<stats>`: só `ships_owned` e `money_player` são retidos. Teste com 500 000 stats: **55,9 MB retidos antes**,
  < 4 MB depois.
- `info/patches`: limite `maxExtensions` (padrão 10 000) → `LIMIT_EXCEEDED`.
- ADR 0004 registra que memória não é O(profundidade + naves) absoluto (token gigante) e a falta de detecção de
  alteração concorrente; ADR 0006 separa redistribuição, modificação e uso como dependência.

### 6.5 Mutações

| Mutação temporária | Resultado |
| --- | --- |
| remover o filtro `campaignId` do `reload` | 1 teste falhou (campanha B invalidada) |
| validar IDs com `isInt64String` | 4 testes falharam |
| reter todos os `<stat>` | teste de memória falhou |

Arquivos restaurados e conferidos idênticos (`cmp`).

### 6.6 Verificações locais

```text
$ pnpm install --frozen-lockfile && pnpm check      (sem node_modules/dist)
> eslint .                          → 0 problemas
> tsc -p tsconfig.json --noEmit     → 0 erros
> vitest run                        → Test Files 7 passed (7) · Tests 74 passed (74)
> tsc -b tsconfig.build.json        → ok
exit=0
```

`vitest run` repetido mais 3×: 74/74.

### 6.7 Save real, novamente (somente cópia)

O jogo estava **aberto** durante este ciclo (processo iniciado às 11:49) e regravou o quicksave às 15:02, depois do
ciclo anterior. Por isso o SHA-256 do original mudou de `F738…6C6E` para `6FE0…2DD4`: escrita do próprio jogo,
não do leitor (que só abriu cópias). Procedimento repetido sobre o quicksave atual:

| Medida | Valor |
| --- | --- |
| SHA-256 do original antes da cópia | `6FE097BAD91F583205A1B1875A49E01BA260521A0D64E4B6EAE531F10FE52DD4` (65.810.942 bytes, mtime 15:02:34) |
| SHA-256 da cópia | idêntico |
| SHA-256 do original depois da leitura | idêntico; tamanho e mtime inalterados |
| Leitura da cópia com `--max-old-space-size=48` | exit 0, 8,2 s, 546.423.601 bytes XML |
| Resultado | `modified: false`, 14 naves, `money.raw = "18145258"` (`unit: "unknown"`), 3/3 cross-checks ok, 0 avisos |

A cópia do ciclo anterior (`F738…`) também foi relida com o código novo: 12 naves, `raw = "17493046"`, 3/3 ok.

## 7. CI no GitHub

| Commit | Run | Resultado |
| --- | --- | --- |
| `1759742` (original) | [49006554398](https://github.com/LeonardoSSm/aurora-x4-bridge/actions/runs/49006554398) | 4/4 jobs com sucesso (ubuntu Node 22, ubuntu Node 24, windows Node 24, no-sensitive-files) |
| `d6a6224` (correção dos bloqueadores) | [49009272304](https://github.com/LeonardoSSm/aurora-x4-bridge/actions/runs/49009272304) | **Success**, 4/4 jobs com sucesso, 1 min 6 s (evento `pull_request` synchronize) |

SHA completo do commit de correção: `d6a62240a82a056c3790ee3b4c5fdd21849928fc`. Este registro entra num commit só de documentação; o CI desse
commit é informado no comentário de homologação do PR #2, para não gerar um ciclo infinito de "atualizar evidência".
