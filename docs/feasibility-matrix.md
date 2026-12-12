# Matriz de viabilidade — C00, atualizada no C01 e no C02.1

Legenda: **Verificado** = executado/observado nesta máquina com evidência · **Pesquisado** = fonte primária lida,
não executado · **Hipótese** = plausível, sem evidência · **Pendente** = depende de ação/autorização do PO.

Ambiente: Windows 11, X4: Foundations **9.00** Steam (buildid 27093066; save build 634655), só DLCs oficiais,
sem mods/workshop instalados. Pesquisa nas páginas oficiais dos mods em 2026-12-12.

## Fontes de dados

| # | Capacidade | Status | Evidência / fonte | Pendência |
| --- | --- | --- | --- | --- |
| 1 | Ler save `.xml.gz` e `.xml` em streaming, sem mod | **Verificado** | save real 558 MB XML: ~8 s, resultado idêntico gz/xml, heap V8 limitado a 48 MB | — |
| 2 | Metadados: versão, build, tempo de jogo, `modified`, extensões | **Verificado** | `modified=false`, versão 900, 5 DLCs, `gameTimeMs` | — |
| 3 | Caixa do jogador | **Verificado** (valor bruto) / **Não confirmado** (unidade; evidência interna forte de créditos no C01: último saldo do log `money` = `player@money` × 100 nos 2 saves) | `player@money` = conta da facção = `stat money_player` (2 quicksaves); `stat trade_value` em Cr por ordem de grandeza (ver schema); evidência da Aurora (25005109 ↔ ~25 mi Cr) | PO compara `raw` com a UI do mesmo save; até lá `amountCents=null` |
| 4 | Naves do jogador | **Verificado** | 12 naves = `stat ships_owned` 12 | — |
| 5 | Histórico de trades no save (`economylog`) e receita bruta por nave | **Verificado (C01)** | 718/718 (675/675) trades vinculados ao log `money`; 711 (668) creditados com delta conhecido; variação de saldo = `price × v`, exata ou truncada, sem exceção; 0 ativos fora da tolerância de 99¢/trade creditado | `b`/`bmax` desconhecidos; janela limitada pelo jogo |
| 6 | Estações / construção | **Verificado (C01)** | módulos, plano e buildstorage nos 2 saves; canteiro de obras (`state=construction`) explica `stations_owned=0` no 1º save | ware de produção por módulo não deduzido |
| 7 | Near-live sem mod: ler o save com o jogo aberto | **Consistência do resultado verificada (C01); leitura de saves ativos não homologada** | identidade do arquivo antes e depois, retentativa, parse com o arquivo fechado; testes de concorrência; cópias de saves reais lidas em cerca de 11 s | no Windows, rename sobre arquivo aberto dá `EPERM` e pode interferir no save do jogo; reduzir a janela não elimina o risco; como o X4 grava é desconhecido; **não** testado contra uma regravação real. Uso homologado: cópias estáveis. Estratégia sem bloqueio a validar no C02, em campanha descartável, com autorização do PO (ADR 0007) |
| 8 | Log do jogo vanilla (`-logfile`) | **Pesquisado** | X4 Log Watcher (Nexus 1669) exige "command line switches" para gerar log | testar local (protocolo T1) |
| 9 | Lua Log API 1.01 | **Pesquisado** | Nexus 2473 / Workshop 3823580916, ChemODun, atualizado 2026-11-17. Só escreve linhas `[UI     ] t [INFO   ] …` no log do jogo; linha ≤ ~8000 chars; testada pelo autor em 8.00/9.00; **requer Protected UI Mode desativado** | não instalado; protocolo T3 |
| 10 | Extra UI API 1.05 — `GetEconomyTradeLog`, `Available()` | **Pesquisado** | Nexus 2602 / Workshop 3839783822, ChemODun, 2026-11-22. Preço unitário em centavos; buyer/seller como número (0 = sem objeto); histórico limitado, load descarta parte; janela por tempo barata; verificado pelo autor em 9.00 Steam; falha fechada em build desconhecido; requer Lua Log API ≥1.00 e Protected UI off | não instalado; protocolo T4 |
| 11 | Canal live completo (mod próprio → log → tail externo) | **Hipótese** | arquitetura deduzida das duas páginas; nenhum dos mods é servidor | C02, após protocolo |
| 12 | Efeito de Protected UI off / extensões em `modified` | **Desconhecido — crítico** | nenhuma fonte afirma; "save state: No" das páginas trata de compatibilidade, não de `modified` | protocolo T2–T5 em cópia isolada |
| 13 | Acesso direto por ChatGPT/agentes | **Não testado, não afirmado** | — | C04 (MCP loopback) |
| 14 | Ingestão incremental de log (offset, checkpoint, rotação, truncamento, dedup, quarentena) | **Homologado com restrições, só logs sintéticos (C02.1; ADR 0008)** | `packages/log-ingest`; testes em CI (Ubuntu e Windows); mutação 18/18 + 31/31 (revisão do PR #6: outbox com ACK, linhagem persistida, janelas íntegras, guardas por caminho físico, escritor único, leitura verificada) | não prova formato, disponibilidade nem segurança do log real; R1 no C02.2 |
| 15 | Leitura do log sem atrapalhar o jogo no Windows | **Medido só em arquivo sintético** | descritor aberto só durante a leitura; outro escritor consegue append, truncar e renomear; **substituir por rename dá `EPERM`** (ADR 0008) | como o X4 grava e rotaciona o log é desconhecido; medir no C02.2 |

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

## Conclusão do C01

- **Receita bruta por nave e estações:** extraídas e conferidas contra dados independentes do próprio save
  (log `money` × log `trade`, stats).
- **Leitura concorrente:** o resultado é consistente (mudança detectada, resultado descartado). Isso não protege o
  save do jogo: no Windows, um rename sobre arquivo aberto falha, e reduzir a janela não elimina o risco.
  **Homologado só para cópias estáveis** (jogo fechado ou save que o jogo não usa mais). Ler ou automatizar a
  leitura de saves ativos fica proibido até o C02 validar uma estratégia sem bloqueio, em campanha descartável e
  com autorização do PO.
- **Unidade do saldo:** a decisão de ativar `amountCents` está com a Aurora/PO.
- **Coleta de logs do jogo:** fora do C01, proposta para o C02 junto com o protocolo live.

## Conclusão do C02.1

- Infraestrutura de coleta incremental pronta e testada **somente com logs sintéticos**. A CLI recusa o transporte
  `game-log` (não homologado) e exige `--synthetic`, que é declaração do operador, não prova de origem.
- Protocolo de linha `AURORA-X4|v1` proposto, não verificado. Campanha e sessão só por linha explícita.
- R1, R7 e R9 preparados em `docs/c02-2-protocolo-experimental.md`, **bloqueados** até autorização do PO.
- A permissão do autor das APIs para um mod próprio dependente segue **não determinada** (exige contato que só o PO
  pode autorizar).
