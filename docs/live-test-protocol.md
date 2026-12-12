# Protocolo de teste live isolado — C00

> **C02:** a execução foi reescrita em `docs/c02-2-protocolo-experimental.md` (R1, R7, R9), bloqueada até a
> autorização do PO. O formato de linha `v0` abaixo foi substituído pelo `AURORA-X4|v1` proposto em
> `docs/contracts/log-ingest.md`. Este documento fica como registro das perguntas e dos critérios de decisão.

**Status: não executado.** Este protocolo é a entrega do C00 para a investigação live: a execução local não foi
feita porque exige instalar extensões e alterar configuração do jogo, o que só pode acontecer em ambiente isolado,
com backup e autorização explícita do PO. Nenhum mod foi baixado ou instalado.

## Perguntas que o teste responde

1. `-logfile` (vanilla) altera `modified`? Onde o arquivo é escrito e com que cadência é descarregado?
2. Desativar **Protected UI Mode** sem nenhum mod altera `modified`?
3. Carregar Lua Log API / Extra UI API altera `modified`? A marca persiste **depois de remover** as extensões?
4. `ExtraUI.Available()` retorna o 10º flag (trade log) verdadeiro neste build (9.00 Steam 27093066)?
5. Formato, cadência e custo de `GetEconomyTradeLog` relayado por linhas de log; latência até o leitor externo.
6. IDs: o número de `ConvertStringTo64Bit` bate com o `[0x…]` do save para o mesmo objeto?

## Pré-condições (todas obrigatórias)

- [ ] Autorização escrita do PO para este teste, nesta máquina, nesta data.
- [ ] **Isolamento**: preferir conta Windows separada ou máquina separada com a mesma build. Se for a mesma conta:
      Steam Cloud desligado para o X4 durante o teste (senão a nuvem propaga saves alterados).
- [ ] Backup integral de `%USERPROFILE%\Documents\Egosoft\X4\<id>\` em zip **fora** do OneDrive, com manifesto
      SHA-256 de cada arquivo (`Get-FileHash`), conferido antes de começar.
- [ ] Save de teste = **cópia** de um save da campanha, gravada em slot novo (`save_9xx`); autosave desligado.
- [ ] Mods instalados **manualmente** (pasta `extensions\`), nunca por inscrição no Workshop (que atualiza sozinha).
      Registrar versão e SHA-256 do zip baixado das páginas oficiais (Nexus 2473 e 2602).
- [ ] Ferramenta de medição: `aurora-x4-collector snapshot --save <save> --allow-root <pasta>` → `campaign.modified`,
      `campaign.extensions`, `campaign.extensionHistory`.

## Passos

Cada passo: carregar o save do passo anterior, jogar 5 min de jogo em SETA desligado, salvar em slot novo,
sair do jogo, rodar a CLI no save novo e anotar `modified`, `extensions`, `extensionHistory`.

| Passo | Mudança | Medir |
| --- | --- | --- |
| T0 | nenhuma (baseline vanilla) | `modified` deve ser false; controle |
| T1 | iniciar com `-logfile debuglog.log` | `modified`; local e tamanho do log; flush durante o jogo (tail enquanto roda) |
| T2 | + Protected UI Mode **desativado**, sem mods | `modified` |
| T3 | + Lua Log API (versão registrada) | `modified`; linha de teste do mod de sonda (abaixo) no log |
| T4 | + Extra UI API (versão registrada) + mod de sonda | `modified`; `Available()`; trades relayados; cadência/latência |
| T5 | remover extensões, reativar Protected UI, carregar save de T4, salvar | `modified` persiste? `extensionHistory`? |
| T6 | restaurar backup e conferir manifesto SHA-256 | todos os hashes iguais ao manifesto |

Parar imediatamente e ir a T6 se qualquer save da campanha original mudar de hash.

## Mod de sonda (especificação do C00; formato `v0` substituído por `v1` no C02.1; não implementado)

Somente leitura; chama **apenas** `ExtraUI.Available()` e `ExtraUI.GetEconomyTradeLog`; escreve via `UIInfo`.
Nenhuma outra função da Extra UI API.

```lua
-- aurora_probe (pseudo-código para C02; NÃO testado)
local last = nil
local function tick()
  if not (ExtraUI and UIInfo) then return end
  local flags = { ExtraUI.Available() }
  if not flags[10] then UIInfo("AURORA-X4|v0|status|tradelog=unavailable"); return end
  local start = last or (C.GetCurrentGameTime() - 600)   -- reler o último instante, inclusive
  ExtraUI.GetEconomyTradeLog(function(t, ware, buyer, seller, price, amount)
    UIInfo(string.format("AURORA-X4|v0|trade|%.3f|%s|%s|%s|%s|%s", t, ware, tostring(buyer), tostring(seller), tostring(price), tostring(amount)))
    last = t
  end, start)
end
-- agendamento a cada N segundos de tempo real (definir no C02)
```

Linha esperada no log (formato documentado pela Lua Log API): `[UI     ] <tempo> [INFO   ] AURORA-X4|v0|trade|…`.
O leitor externo fará tail do arquivo com fallback por polling (lição do X4 Log Watcher). No C02.1 esse leitor foi
implementado e testado com logs sintéticos (`packages/log-ingest`, ADR 0008); no v1, os trades vêm em janelas
`window-begin`/`window-end` e campanha e sessão vêm de uma linha `session` explícita.

## Critérios de decisão

| Resultado | Decisão proposta |
| --- | --- |
| `modified` continua false em T1–T5 | live viável na campanha principal, opt-in explícito do PO |
| `modified` vira true em T2–T4 mas volta a false em T5 | live só com consciência do PO; documentar |
| `modified` vira true e **persiste** em T5 | live **nunca** na campanha original; só em campanha descartável; produto segue offline + polling de saves |
| `Available()[10]` falso nesta build | live indisponível nesta build; fallback polling de saves |

## Fallback (sem mods)

Polling somente leitura de novos autosaves/quicksaves → `save-reader` → `economylog` (C01). Freshness = intervalo
de autosave configurado no jogo. Não altera a campanha.

**Suspenso** até o C02 validar uma estratégia que não bloqueie o jogo (ADR 0007): no Windows, ler um save ativo
pode interferir no salvamento. Até lá, só cópias estáveis.
