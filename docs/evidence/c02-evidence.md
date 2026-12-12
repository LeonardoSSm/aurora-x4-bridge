# Evidências do C02

Issue #5. Executora: Helena (Claude Code). Data: 2026-12-12.
Ambiente: Windows 11 Pro, Node 24.14.0, pnpm 9.15.9.

Legenda:

- **verificado:** executado, com o resultado abaixo.
- **não verificado:** não foi possível executar.
- **bloqueado:** depende de autorização do PO (C02.2).

O C02 roda em duas etapas, conforme a aprovação da Aurora na issue #5:

- **C02.1** (este PR): R3, R4, R5, R6 e R8 com logs sintéticos, mais a preparação documental de R1, R7 e R9.
- **C02.2:** bloqueado até a autorização expressa do PO.

**Nada no C02.1 tocou o jogo:** o X4 não foi iniciado com parâmetros, nenhuma extensão foi instalada ou configurada,
nenhum log real foi aberto e nenhum save ativo foi lido. Todos os logs usados são sintéticos, gerados pelos testes
em pastas temporárias. Nenhum arquivo de log foi versionado.

## 1. Verificações do repositório (verificado)

| comando | resultado |
| --- | --- |
| `pnpm lint` | 0 problemas |
| `pnpm typecheck` | 0 erros |
| `pnpm test` | 19 arquivos, 243 testes, todos passando (eram 150 no C01) |
| `pnpm build` | ok |
| `pnpm check` (os quatro acima em sequência) | exit 0 |
| instalação limpa | ver seção 6 |
| CI | ver seção 7 |

## 2. Testes novos, por requisito (verificado)

| req. | arquivo | testes | o que prova |
| --- | --- | --- | --- |
| R3 | `packages/log-ingest/test/lines.test.ts` | 11 | LF, CRLF, CR sozinho como conteúdo; UTF-8 fragmentado (mesmo resultado para chunks de 1 a 9 bytes); CRLF partido entre chunks; UTF-8 inválido em quarentena; BOM só no offset 0; linha acima do limite sem buffer, inclusive atravessando leituras; reuso do buffer de leitura (regressão); `lineId` físico |
| R3/R4 | `packages/log-ingest/test/tailer.test.ts` | 17 | append e linha parcial; caractere cortado no fim do arquivo; arquivo ausente; limites de registros e de bytes sem perda nem repetição; retomada em qualquer prefixo com os mesmos `lineId`; truncamento; **truncado e regravado além do offset** (`rewritten`); regravação idêntica indetectável (limite declarado); rotação com dados não lidos drenada antes do arquivo novo, inclusive a última linha sem terminador; drenagem em vários lotes; rotação sem candidato vira `rotated-unread`; candidato com o mesmo nome e outra identidade é ignorado |
| R3 | `packages/log-ingest/test/store.test.ts` | 11 | commit e load; **crash entre o temporário e o rename** mantém o anterior; JSON truncado, byte alterado, schema desconhecido e arquivo vazio dão `CHECKPOINT_CORRUPT`; campos inválidos com checksum recalculado são recusados; checkpoint de outro log é recusado; o corrompido é movido, nunca apagado; pasta de estado recusada dentro de um repositório Git (inclusive este), sem criar diretório (regressão), quando é relativa ou quando se sobrepõe à pasta do log |
| R4 | `packages/log-ingest/test/identity.test.ts` | 3 | inode decide com identidade forte; birthtime só quando os dois lados informam; identidade fraca; `sameIdentity` estrita entre o stat do caminho e o fstat do descritor |
| R3–R6 | `packages/log-ingest/test/telemetry.test.ts` | 39 | ver a lista abaixo |
| R3 | `packages/log-ingest/test/loop.test.ts` | 3 | contrapressão: com um consumidor lento, nunca há duas leituras em voo, cada lote respeita `maxRecords` e nada se perde; abort |
| R8 | `packages/log-ingest/test/loop.test.ts` | (1 dos 3) | `save-reader` e `contracts` não dependem de `log-ingest` |
| R3 | `packages/log-ingest/test/sharing.test.ts` | 2 | medição em arquivo sintético com o descritor aberto como na leitura: append, truncamento e rename para outro nome funcionam; **substituir por rename dá `EPERM` no Windows** |
| R3 | `packages/save-reader/test/no-write.test.ts` | +1 | guarda estática estendida a `log-ingest/src`; só `checkpoint-store.ts` pode escrever, e mesmo ele não pode apagar, truncar, executar processos nem usar `eval` |
| R5/R8 | `apps/collector/test/logs.test.ts` | 6 | `--synthetic` obrigatório; execução completa, sem modificar o log; segunda execução não relê; vínculo restaurado do checkpoint; arquivo ausente; corrupção com exit 3 e reset explícito; erros de uso |

O que os 39 testes de `telemetry.test.ts` provam:

- **R5:** eventos válidos pelo `validateTradeEvent`, com `source: extra-ui-api-tradelog`.
- **R5:** 12 formas de linha inválida vão para a quarentena com o motivo, incluindo id no formato `[0x..]` do save.
- **R5:** 7 formas de janela inválida.
- **R5:** `oversized` e `invalid-utf8` em quarentena.
- **R5:** janelas sobrepostas não duplicam; dois trades idênticos no mesmo instante são dois eventos.
- **R5:** transporte `game-log` recusado.
- **R3:** janela que atravessa leituras segura o checkpoint antes dela.
- **R3:** crash antes do commit, crash durante a gravação e crash depois do commit, com replay idempotente.
- **R3:** checkpoint corrompido: falha por padrão, reset só explícito.
- **R3:** janela maior que o lote, sem travar a leitura; janela que só cruza o fim do lote é aceita (regressão).
- **R4/R6:** uma geração nova esquece o vínculo.
- **R6:** rotação drenada usa o vínculo da geração antiga.
- **R6:** duas campanhas no mesmo fluxo ficam separadas; o reload de uma não toca a outra; sessão antiga dá
  `stale-session`.
- **R6:** a mesma sessão em outra campanha dá `campaign-mismatch`.
- **R6:** um nome de arquivo com `campaign=…` não vincula nada.

### Mutação (verificado)

Script local, fora do repositório. Ele aplica um mutante por vez, roda os testes do módulo e restaura o arquivo.
Resultado: **18/18 mutantes mortos**.

| módulo | mutantes |
| --- | --- |
| `lines.ts` | sem cópia do buffer; BOM fora do offset 0 |
| `tailer.ts` | sem detecção de truncamento; sem conferência de âncoras; sem `finish()` na drenagem; escrita em disco |
| `identity.ts` | sem comparação de inode; `sameIdentity` só por `dev` |
| `telemetry.ts` | vínculo não reiniciado na geração nova; sem conferência de `count`; sem exigir sessão; sem limite superior da janela; janela que cruza o lote rejeitada; `settled` com janela aberta; `source` trocado |
| `loop.ts` | commit de todos os registros em vez dos confirmados |
| `checkpoint.ts` | sem conferência de checksum |
| `checkpoint-store.ts` | sem recusa de pasta dentro de repositório |

O primeiro rodada deixou um sobrevivente: `sameIdentity` só era exercida por uma corrida entre o `stat` e o `open`.
A função foi movida para `identity.ts` e ganhou teste direto. Um mutante equivalente foi identificado e removido
junto com o ramo redundante que o gerava: com orçamento zero depois da drenagem, `readLines` já devolvia o
checkpoint correto. Ficou só o teste de regressão.

### Defeitos encontrados pelos próprios testes durante a implementação (corrigidos)

1. **Buffer reaproveitado:** o divisor de linhas guardava fatias do buffer de leitura, que é reutilizado no chunk
   seguinte. Linhas longas saíam corrompidas. Agora o divisor copia o que retém; há teste de regressão.
2. **Pasta recusada criada antes da recusa:** a pasta de estado dentro do repositório era criada antes de ser
   recusada. Agora a recusa vem antes de qualquer `mkdir`; há teste de regressão.
3. **Janela legítima rejeitada:** uma janela que só cruzava o fim de um lote era posta em quarentena como
   `window-too-large`, perdendo trades válidos. Agora só a janela que começa no primeiro registro do lote e não
   cabe nele é rejeitada; há teste de regressão.

## 3. CLI construída (verificado)

`pnpm build`, depois `node apps/collector/dist/cli.js logs …` sobre um log sintético na pasta temporária da sessão.
O log tinha 453 bytes, com CRLF, o prefixo da Lua Log API, uma linha comum, um trade fora de janela e uma linha
final parcial.

| execução | resultado |
| --- | --- |
| 1ª (`--synthetic`) | exit 0; `committedOffset` 438 (a linha parcial de 15 bytes ficou para depois); 7 linhas; 1 janela; 2 trades com `source: extra-ui-api-tradelog` (vendedor `0` virou `null`; `t=10.5` virou `10500` ms); 1 linha em quarentena (`trade-outside-window`) |
| 2ª, sem mudança no arquivo | exit 0; 0 linhas lidas |
| sem `--synthetic` | exit 2; `TRANSPORT_NOT_HOMOLOGATED` |

A CI repete esse fluxo num passo próprio, com um log gerado na hora em `$RUNNER_TEMP`.

## 4. Contratos (verificado)

- **Novos e versionados, só aditivos:**
  - `aurora-x4.log-checkpoint/0.1`;
  - `aurora-x4.log-ingest-result/0.1`;
  - `aurora-x4.log-command-result/0.1`;
  - protocolo de linha `AURORA-X4|v1` (status `proposed-unverified`).
- **`trade-event/0.1` inalterado.**
- **Correção do texto da issue #5 (R5):** `TradeObservation` não tem `source`. O `source` pertence ao envelope e ao
  `TradeEvent`, e o valor que o contrato já define para essa fonte é `extra-ui-api-tradelog`, não `live`. A
  implementação usa esse valor sem alterar o contrato.
- **Eventos de save e de fim de sessão** não estão no v1. Eles só serão definidos depois que o R1 mostrar o que o
  jogo expõe.

## 5. Não verificado e bloqueado

| item | situação | por quê |
| --- | --- | --- |
| R1: formato, encoding, rotação e *flush* do log real; disponibilidade das APIs nesta build | **bloqueado** | exige iniciar o jogo com parâmetros e instalar mods (C02.2) |
| R2: mod próprio | **bloqueado** | idem; a permissão do autor das APIs para um mod dependente é **não determinada** |
| R7: `modified` (T0–T6) | **bloqueado** | protocolo pronto em `docs/c02-2-protocolo-experimental.md` |
| R9: leitura concorrente do save sem bloquear o jogo | **bloqueado** | ADR 0007 continua restrito a cópias estáveis |
| leitura do log real sem atrapalhar o jogo | **não verificado** | só medido em arquivo sintético (seção 2, `sharing.test.ts`); como o X4 grava o log é desconhecido |
| exactly-once | **não prometido** | exige efeitos e checkpoint na mesma transação (C03) |
| deduplicação semântica entre execuções da CLI | **não implementado (C03)** | o ledger da CLI vive só durante a execução; o consumidor deduplica por `eventId` |

A integração simulada **não prova** formato, disponibilidade nem segurança do log real.

## 6. Instalação limpa (verificado)

`git clone` da branch no commit `cac1062` para uma pasta temporária **fora** de qualquer repositório, seguido de
`pnpm install --frozen-lockfile --offline` (exit 0) e `pnpm check` (exit 0; 19 arquivos, 243 testes). No clone,
o teste que recusa a pasta de estado "dentro deste repositório" usou o `.git` do próprio clone.

## 7. CI (verificado)

Execução 10 do workflow CI (id 49036364433), disparada pelo PR #6 no commit `9b454ce`: **4/4 jobs com sucesso**.

| job | resultado | passo "CLI smoke test (log sintético…)" |
| --- | --- | --- |
| check (ubuntu-latest, node 22) | success | success |
| check (ubuntu-latest, node 24) | success | success |
| check (windows-latest, node 24) | success | success |
| no-sensitive-files | success | — |

No Windows da CI, `sharing.test.ts` confirmou o `EPERM` ao substituir por rename o arquivo aberto. No Ubuntu, a
mesma operação é permitida. O commit seguinte só acrescenta esta seção (documentação) e roda a CI de novo.
