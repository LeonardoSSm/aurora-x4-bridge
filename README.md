# Aurora X4 Bridge

Ponte **local e somente leitura** entre X4: Foundations e agentes de IA.
C01 (extração econômica, receita por nave e estações, issue #3) homologado **para uso offline sobre cópias estáveis**.
C00 (fundação técnica, issue #1) homologado e integrado. Próximo: C02 (logs do jogo e protocolo de leitura
concorrente), em definição.

> Estado: leitura offline verificada em **cópias** de saves reais 9.00; live **não** implementado nem testado
> (ver `docs/feasibility-matrix.md`). Nada aqui escreve na campanha.

## O que funciona hoje

`aurora-x4-collector snapshot` lê um save `.xml` ou `.xml.gz` e imprime um JSON com:

- versão/build, tempo de jogo, indicador `modified` e extensões;
- caixa do jogador: valor bruto; unidade ainda não confirmada, provavelmente créditos;
- naves do jogador: id, código, classe, macro, setor;
- **receita bruta por nave** na janela de trades retida pelo jogo: vendas, compras, por ware, conferida contra os
  lançamentos de saldo;
- **estações** do jogador: módulos, plano de construção, armazém de construção;
- opcionalmente, a lista de trades no formato do contrato `trade-event`;
- cross-checks contra as estatísticas do próprio jogo.

**Receita bruta não é lucro.** É o valor bruto dos trades na janela que o jogo retém, não a receita histórica
completa, atribuído aos ativos identificáveis no save.

**Leia sempre uma cópia estável:** feita com o jogo fechado, ou de um save que o jogo não usa mais. Não aponte o
leitor para o quicksave ou autosave ativo. No Windows, um arquivo aberto pelo leitor pode fazer o save do jogo
falhar (`docs/adr/0007-leitura-concorrente-do-save.md`).
Campos ausentes são `null`; o que não é extraído aparece como `unsupported`. Formato: `docs/contracts/snapshot.md`.

## Setup

Requisitos: Node `^22.13` ou `>=24` (`.nvmrc` = 24) e pnpm 9 (via Corepack).

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm check          # lint + typecheck + test + build
```

## Uso

```bash
pnpm build
node apps/collector/dist/cli.js snapshot --save fixtures/synthetic-save.xml --pretty
```

Com um save real: **feche o jogo**, copie o save para uma pasta de trabalho e leia só a cópia. A própria cópia
lê o original, por isso também é feita com o jogo fechado. O caminho é sempre explícito, e `--allow-root` restringe
a leitura à pasta de trabalho.

```powershell
# Com o X4 fechado. <steamid> e save_001 são exemplos.
$work = "$env:USERPROFILE\aurora-x4-work"
New-Item -ItemType Directory -Force $work | Out-Null
Copy-Item "$env:USERPROFILE\Documents\Egosoft\X4\<steamid>\save\save_001.xml.gz" "$work\save_001.xml.gz"
node apps/collector/dist/cli.js snapshot --save "$work\save_001.xml.gz" --allow-root $work --pretty
```

Concorrência: o leitor abre o arquivo só para leitura, sem lock explícito, copia os bytes para memória e fecha o
arquivo antes de parsear. A identidade do arquivo é verificada antes e depois; se mudar, o resultado é descartado
e a leitura é repetida. Isso protege a **consistência do resultado**, não o save do jogo.

No Windows, substituir por *rename* um arquivo que está aberto falha com `EPERM`. Encurtar a janela de leitura
não elimina esse risco, e este projeto não afirma que o jogo nunca espera pelo arquivo. A leitura direta ou
automática de saves ativos **não é homologada**. Uma estratégia que não bloqueie o jogo será validada no C02, em
campanha descartável e com autorização expressa do PO (ADR 0007).

Opções:

- `--trades`: lista de trades;
- `--money-log`: lista de movimentações do log money;
- `--retries`, `--retry-delay-ms`, `--min-stable-ms`;
- `--max-file-mb`, `--max-uncompressed-mb`, `--timeout-s`;
- `--pretty`, `--help`.

Exit codes:

| código | significado |
| --- | --- |
| `0` | ok |
| `2` | uso/caminho |
| `3` | arquivo inválido, limite, ou save alterado durante a leitura |
| `1` | interno |

### Logs sintéticos (C02.1)

`aurora-x4-collector logs` acompanha um arquivo de log por offset. Ele grava um checkpoint local e entrega trades
do protocolo **proposto** `AURORA-X4|v1` (`docs/contracts/log-ingest.md`). No C02.1 o comando aceita **somente
logs sintéticos**: o transporte `game-log` é recusado, `--synthetic` é obrigatório e o resultado traz
`evidence: "synthetic"`. `--synthetic` é uma declaração de quem executa, não prova de origem: o comando não tem como
distinguir um arquivo sintético de um log real. Não aponte o comando para o log real do jogo; isso pertence ao C02.2,
que depende de autorização do PO.

```powershell
$state = "$env:LOCALAPPDATA\aurora-x4\state"   # fora do repositório e fora da pasta do log
node apps/collector/dist/cli.js logs --synthetic --log .\meu-log-sintetico.txt --state-dir $state --pretty
# depois de processar as entregas até o seq N (lastSeq do resultado):
node apps/collector/dist/cli.js logs --synthetic --log .\meu-log-sintetico.txt --state-dir $state --ack N
```

- Só linhas completas são consumidas. Truncamento, regravação e rotação abrem uma geração nova e uma lacuna
  explícita.
- Campanha e sessão vêm só de uma linha `session`, nunca do nome do arquivo.
- Linhas rejeitadas vão para a quarentena, com o motivo.
- Cada efeito (trade, quarentena, lacuna, `session-reload`) é uma entrega numerada (`seq`), gravada junto com o
  checkpoint. Toda execução emite todas as entregas pendentes até o `--ack`. Ler o stdout não confirma nada.
- A entrega é **pelo menos uma vez**. Deduplique por `seq` só dentro do mesmo checkpoint e, entre execuções, trades
  por `eventId`.
- O ACK é **cumulativo**: envie `--ack N` só depois de ter persistido tudo até `N`.
- Um coletor por checkpoint: um segundo recebe `CHECKPOINT_LOCKED` (exit `3`); uma escrita concorrente sem lock dá
  `CHECKPOINT_CONFLICT`.
- Checkpoint corrompido gera exit `3`; `--reset-corrupt-checkpoint` recomeça, preserva uma cópia e registra a lacuna.

**Homologado com restrições** (ADR 0008): só logs sintéticos, em ambiente local confiável, com um escritor e
checkpoint íntegro. Em particular:

- O reset recomeça o `seq` em 1. Não o use se já houve consumidor ou ACK; em vez disso, use um checkpoint novo e
  reconcilie.
- `--break-stale-lock` é manutenção exclusiva: não o use com outra instância iniciando.
- `--max-pending` é um limiar entre lotes, não um teto.
- A durabilidade cobre falha de processo, não queda de energia.
- As guardas de caminho não são sandbox.
- Logs reais, rotação real, comportamento no Windows com o jogo e `modified` **não** estão homologados.
- Limites e o que não foi medido: `docs/adr/0008-ingestao-incremental-de-logs.md`.

## Estrutura

```
apps/collector          CLI (snapshot com retentativa; logs sintéticos)
packages/contracts      contratos versionados: snapshot, trade-event, primitivas int64/centavos/ms
packages/save-reader    leitor XML/GZIP seguro e somente leitura: estabilidade, limite de token, economia, estações
packages/log-ingest     ingestão incremental de logs: offset, checkpoint, rotação/truncamento, quarentena (C02.1)
fixtures/               saves SINTÉTICOS que espelham paths reais
docs/                   arquitetura, ADRs, schema observado, contratos, viabilidade, protocolo live, evidências
```

## Documentação

- `docs/architecture.md` — visão, organização, limites de confiança
- `docs/adr/` — decisões 0001–0008
- `docs/save-schema-x4-9.00.md` — paths observados no save real e unidade monetária
- `docs/contracts/` — saída da CLI, contrato de trade incremental (dedup, rollback, lacunas) e ingestão de logs
- `docs/feasibility-matrix.md` — o que foi verificado, pesquisado, hipótese ou pendente
- `docs/live-test-protocol.md` — perguntas e critérios do teste isolado de Lua Log API / Extra UI API (não executado)
- `docs/c02-2-protocolo-experimental.md` — protocolo do C02.2 (R1, R7, R9), bloqueado até autorização do PO
- `docs/evidence/c00-evidence.md`, `docs/evidence/c01-evidence.md`, `docs/evidence/c02-evidence.md` — comandos executados e resultados

## Roadmap

| Ciclo | Escopo | Estado |
| --- | --- | --- |
| C00 | pesquisa, arquitetura, PoC | **homologado** |
| C01 | economia e receita por nave, estações, leitura consistente do save (coleta de logs transferida para o C02) | **homologado** (offline, cópias estáveis) |
| C02 | logs do jogo (ingestão incremental), adaptador opcional Extra UI API / Lua Log API, protocolo de leitura concorrente | C02.1 (logs sintéticos) em homologação; C02.2 bloqueado até autorização do PO |
| C03 | persistência SQLite e inteligência econômica | — |
| C04 | API REST NestJS e MCP (loopback) | — |
| C05 | geração/validação de planos industriais XML | — |
| C06 | dashboard React e tempo real | — |
| C07 | alertas e recomendações | — |
| C08 | ordens autorizadas pelo usuário (escopo separado, após revisão de segurança) | — |

## Segurança (resumo)

Somente leitura; sem shell/exec/Lua arbitrário/`RunScriptAction`; API futura em loopback; nenhuma telemetria a
terceiros; testes com extensões só em cópia isolada com backup e autorização do PO; nenhum save, log, dump ou
caminho pessoal versionado (repositório público). Detalhes: `docs/adr/0006-seguranca-e-limites-de-confianca.md`.
