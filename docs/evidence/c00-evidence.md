# Evidências do C00

Executor: Helena (Claude Code). Data: 2026-12-12. Máquina: Windows 11 Pro, Node v24.14.0, pnpm 9.15.9.
Dados pessoais (caminhos, Steam ID, nome do jogador, GUID da campanha, nomes de naves) foram omitidos.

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

(`extensions` resumido para ids.) `savedAt` (14:16:40 BRT) bate com o mtime do arquivo (14:16:48 BRT).

## 4. Pesquisa de integração live

Páginas oficiais lidas em 2026-12-12 (resumo e versões em `docs/feasibility-matrix.md`):
Extra UI API 1.05 (Nexus 2602), Lua Log API 1.01 (Nexus 2473), X4 Log Watcher 0.9.0 (Nexus 1669),
Supply Chain View 0.6.0 (Nexus 2371), X4 AI Assistant Toolkit 4.1.0 (Nexus 2186).
**Nada foi baixado ou instalado.** Execução live: não realizada — ver `docs/live-test-protocol.md`.

## 5. Não verificado / pendente

| Item | Por quê | Como fechar |
| --- | --- | --- |
| Unidade de `player@money` (centavos) | inferida; precisa da UI do jogo | PO abre o quicksave e confirma 174.930,46 Cr |
| Qualquer comportamento live | exige instalar mods / mudar Protected UI Mode | protocolo isolado com autorização do PO |
| Efeito em `modified` | idem | protocolo T2–T5 |
| CI no GitHub | depende do primeiro push/PR | verificar o run do workflow no PR |
| Semântica de `v`, `b`, `bmax` no `economylog` | fora do escopo do C00 | C01 |
| Dependência de mods de terceiros por API (licença) | permissões exigem contato com o autor | PO/Aurora antes do C02 |
