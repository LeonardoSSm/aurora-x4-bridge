# Matriz de viabilidade — C00

Legenda: **Verificado** = executado/observado nesta máquina com evidência · **Pesquisado** = fonte primária lida,
não executado · **Hipótese** = plausível, sem evidência · **Pendente** = depende de ação/autorização do PO.

Ambiente: Windows 11, X4: Foundations **9.00** Steam (buildid 27093066; save build 634655), só DLCs oficiais,
sem mods/workshop instalados. Pesquisa nas páginas oficiais dos mods em 2026-12-12.

## Fontes de dados

| # | Capacidade | Status | Evidência / fonte | Pendência |
| --- | --- | --- | --- | --- |
| 1 | Ler save `.xml.gz` e `.xml` em streaming, sem mod | **Verificado** | save real 558 MB XML: ~8 s, resultado idêntico gz/xml, heap V8 limitado a 48 MB | — |
| 2 | Metadados: versão, build, tempo de jogo, `modified`, extensões | **Verificado** | `modified=false`, versão 900, 5 DLCs, `gameTimeMs` | — |
| 3 | Caixa do jogador | **Verificado** (valor bruto) / **Não confirmado** (unidade; provável créditos) | `player@money` = conta da facção = `stat money_player` (2 quicksaves); `stat trade_value` em Cr por ordem de grandeza (ver schema); evidência da Aurora (25005109 ↔ ~25 mi Cr) | PO compara `raw` com a UI do mesmo save; até lá `amountCents=null` |
| 4 | Naves do jogador | **Verificado** | 12 naves = `stat ships_owned` 12 | — |
| 5 | Histórico de trades no save (`economylog`) | **Verificado** (path e unidade de preço) | 1.845.500 entradas `log`; preço ×100 de `wares.xml` | parser incremental (C01); semântica de `v`, `b`, `bmax` |
| 6 | Estações / construção (Nexus Industrial) | **Hipótese** | 1 `station` do jogador + `stations_owned=0` | C01 |
| 7 | Near-live sem mod: observar novos autosaves/quicksaves | **Hipótese viável** | saves trazem `game@time` e `economylog` com tempos; leitura é só leitura | medir intervalo de autosave e custo (C01) |
| 8 | Log do jogo vanilla (`-logfile`) | **Pesquisado** | X4 Log Watcher (Nexus 1669) exige "command line switches" para gerar log | testar local (protocolo T1) |
| 9 | Lua Log API 1.01 | **Pesquisado** | Nexus 2473 / Workshop 3823580916, ChemODun, atualizado 2026-11-17. Só escreve linhas `[UI     ] t [INFO   ] …` no log do jogo; linha ≤ ~8000 chars; testada pelo autor em 8.00/9.00; **requer Protected UI Mode desativado** | não instalado; protocolo T3 |
| 10 | Extra UI API 1.05 — `GetEconomyTradeLog`, `Available()` | **Pesquisado** | Nexus 2602 / Workshop 3839783822, ChemODun, 2026-11-22. Preço unitário em centavos; buyer/seller como número (0 = sem objeto); histórico limitado, load descarta parte; janela por tempo barata; verificado pelo autor em 9.00 Steam; falha fechada em build desconhecido; requer Lua Log API ≥1.00 e Protected UI off | não instalado; protocolo T4 |
| 11 | Canal live completo (mod próprio → log → tail externo) | **Hipótese** | arquitetura deduzida das duas páginas; nenhum dos mods é servidor | C02, após protocolo |
| 12 | Efeito de Protected UI off / extensões em `modified` | **Desconhecido — crítico** | nenhuma fonte afirma; "save state: No" das páginas trata de compatibilidade, não de `modified` | protocolo T2–T5 em cópia isolada |
| 13 | Acesso direto por ChatGPT/agentes | **Não testado, não afirmado** | — | C04 (MCP loopback) |

## Outras referências da issue

| Mod | O que é (verificado na página) | Uso para o projeto |
| --- | --- | --- |
| X4 Log Watcher 0.9.0 (Nexus 1669, ChemODun) | Ferramenta Windows externa que observa arquivos de log do X4 (watch de arquivo/pasta, "forced refresh" quando o watcher do Windows falha, multi-linha) | referência do mecanismo de leitura externa; reforça: precisar de fallback por polling |
| Supply Chain View 0.6.0 (Nexus 2371, stemps123; fonte em github.com/stemps/x4-supply-chain-view) | Aba de UI no jogo: fluxo de wares, estoques, gargalos entre estações do jogador | referência de semântica de gargalos (C03/C07); não exporta dados; licença do código não verificada |
| X4 AI Assistant Toolkit 4.1.0 (Nexus 2186, ttyyygggg; github.com/WingedGuardian/x4-ai-toolkit) | Kit para assistentes de IA modderem X4: conflitos, valores efetivos, inspeção de save antes de remover mod | referência para extração de catálogos (`.cat/.dat`) e inspeção; não é fonte de telemetria; licença não verificada |

## Licenças

Lua Log API e Extra UI API (aba "Permissions and credits"): **proibido** reenviar a outros sites; modificar, usar
assets, criar forks ou modificar via IA **somente com permissão do autor**. Consequência: nada é versionado/empacotado
aqui; uso por dependência em mod próprio requer confirmação com o autor (pendência do C02).

## Conclusão do C00

Coleta offline confiável é **viável e verificada** em dados reais, sem mod. Live é **tecnicamente plausível**,
mas exige mod próprio + dois mods de terceiros + Protected UI off, e o impacto em `modified` é **desconhecido**.
Recomendação: C01 (offline) segue sem dependência do live; C02 só após o protocolo isolado e decisão do PO.
