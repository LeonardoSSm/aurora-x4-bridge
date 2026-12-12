# ADR 0002 — Adaptadores offline (obrigatório) e live (opcional)

- **Status:** proposto (C00) · **Data:** 2026-12-12

## Contexto
O objetivo do C00 é obter dados confiáveis **sem instalar extensões** e descobrir experimentalmente se dá para ter
telemetria em execução sem comprometer a campanha original (`modified="0"`).

Pesquisa (fontes e versões em `docs/feasibility-matrix.md`):
- **Lua Log API 1.01** (Nexus 2473 / Workshop 3823580916) só escreve linhas no log do próprio jogo
  (`[UI     ] <tempo> [INFO   ] texto`). Não é servidor nem canal próprio.
- **Extra UI API 1.05** (Nexus 2602 / Workshop 3839783822) é biblioteca Lua para mods de UI. Expõe
  `GetEconomyTradeLog(onTrade, start, end)` (preço unitário em centavos, histórico limitado) e `Available()`.
  Lê estruturas internas da memória do jogo; escreve memória em algumas funções; requer Lua Log API e
  **Protected UI Mode desativado**. Autor declara verificação em 9.00 Steam.
- Nenhum dos dois expõe HTTP/MCP. O caminho live exigiria **um mod UI próprio** que chame a Extra UI API e escreva
  linhas via Lua Log API no log do jogo (que só existe com `-logfile`), e um leitor externo do arquivo de log.

## Decisão
1. **Offline é a base e não depende de mod** (`save-reader`). O parser offline nunca exigirá mod (restrição da issue).
2. **Live é um adaptador opcional, desligado por padrão**, implementado só no C02 e só se o protocolo isolado
   (`docs/live-test-protocol.md`) mostrar resultado aceitável para o PO quanto a `modified`.
3. Fallback live sem mods: observar novos autosaves/quicksaves (somente leitura) — freshness = intervalo de autosave.
   **Suspenso** (homologação do C01, ADR 0007): ler saves ativos pode interferir no save do jogo no Windows. Só
   depois de o C02 validar uma estratégia sem bloqueio, em campanha descartável e com autorização do PO.
4. Os dois adaptadores emitem os mesmos contratos (ADR 0003); `source` diferencia a origem.

## Consequências
- O C00 não afirma que integração live funciona: nada foi instalado nem testado no jogo.
- "Extensão removível" (save state: "No" nas páginas dos mods) **não** implica preservar `modified=0`; é exatamente
  o que o protocolo mede.
