# Arquitetura — Aurora X4 Bridge

Decisão de base (Aurora): **primeiro validar coleta e contratos, depois implementar serviços.**

## Visão

```
                ┌───────────────────────── máquina do jogador (loopback) ─────────────────────────┐
                │                                                                                  │
  X4: Foundations ──(1) save .xml.gz em disco ──▶ [adaptador offline: save-reader] ──┐             │
        │                                         (C00 PoC, C01 completo)            │             │
        │                                                                             ▼             │
        └─(2) linhas no log do jogo (-logfile) ─▶ [adaptador live opcional] ──▶ contratos versionados │
              escritas por mod UI próprio via         (C02; depende de mods      (packages/contracts)│
              Lua Log API + Extra UI API              de terceiros, isolado)             │           │
                                                                                         ▼           │
                                                     persistência local SQLite (C03) ──▶ API REST/MCP│
                                                                                         (C04, só    │
                                                                                         127.0.0.1)  │
                └──────────────────────────────────────────────────────────────────────────────────┘
```

- **Offline** não depende de nenhum mod. É a fonte de verdade de snapshot e o fallback de tudo.
- **Live** é opcional, desligado por padrão, e só existirá depois do protocolo de `docs/live-test-protocol.md`
  provar o efeito sobre `modified`. Nenhum mod é instalado automaticamente.
- Todo dado carrega **proveniência** (fonte, arquivo, hash, leitor/versão, `observedAt`) e **freshness**
  (`gameTimeMs`, `savedAt`). Snapshot e live nunca se misturam no mesmo objeto.

## Organização do repositório

| Pasta | Ciclo | Conteúdo |
| --- | --- | --- |
| `packages/contracts` | C00 | tipos + validação runtime: snapshot, CLI result, trade-event, primitivas int64/centavos/ms, ledger de referência |
| `packages/save-reader` | C00 (PoC) → C01 | leitor streaming XML/GZIP com limites, autorização de caminho, extrator |
| `packages/log-ingest` | C02.1 | ingestão incremental de logs: offset por linha completa, checkpoint atômico confirmado pelo consumidor, rotação/truncamento com lacunas, protocolo `AURORA-X4\|v1` proposto, quarentena; só transporte sintético |
| `apps/collector` | C00 (CLI) → C01/C02.1 | CLI `snapshot` e `logs --synthetic` |
| `fixtures/` | C00 | saves **sintéticos** que espelham paths reais |
| *(futuro)* `apps/api` | C04 | NestJS REST + MCP, loopback |
| *(futuro)* `apps/dashboard` | C06 | React |

Nada de NestJS, MCP, React ou SQLite no C00 (evitar dependências e serviços prematuros).

## Limites de confiança

| Fronteira | Confiança | Controles |
| --- | --- | --- |
| Arquivo de save | **não confiável** (pode estar truncado, corrompido, ser enorme ou malicioso) | streaming, sem DTD/entidades, limites de tamanho/descompressão/profundidade/tempo/naves, erro explícito |
| Caminho informado | não confiável | caminho explícito, `realpath`, só `.xml`/`.xml.gz`, raízes autorizadas opcionais, sem descoberta automática |
| Log do jogo (C02) | não confiável | UTF-8 estrito; tamanho de linha limitado (64 KiB por padrão; ≈8000 chars pelo jogo); parse estrito com marcador e versão; quarentena com motivo; campanha só por linha explícita; aberto só para leitura e só durante cada leitura (ADR 0008). Log real não homologado no C02.1 |
| Checkpoint local (C02.1) | próprio, mas pode corromper | checksum sobre JSON canônico; gravação atômica; pasta fora de repositórios e da pasta do log; corrompido nunca é reparado em silêncio |
| Mods de terceiros (C02) | código fechado à auditoria contínua, lê/escreve memória do processo do jogo | só funções de leitura; nunca `RunScriptAction`, construção, teleporte, `MoveNPC`, `SetTradeSalvage`; isolamento + backup + autorização do PO |
| Agentes de IA (C04+) | não confiáveis para ações | API somente leitura; sem shell/exec/Lua arbitrário; ordens só no C08 após revisão de segurança |
| Rede | — | loopback por padrão; remoto só com autenticação, autorização e consentimento explícito; nenhuma telemetria a terceiros |

Ver ADRs em `docs/adr/`.
