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
| `pnpm test` | 19 arquivos, 243 testes, todos passando (eram 150 no C01); após a revisão do PR #6: 22 arquivos, 294 testes (seção 8) |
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
| deduplicação semântica entre execuções da CLI | **não implementado (C03)** | o ledger da CLI vive só durante a execução (a linhagem de sessões é persistida, os eventos não); o consumidor deduplica por `seq` e `eventId` |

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

## 8. Revisão estática da Aurora no PR #6 (correções)

A Aurora suspendeu a homologação com dois P0 e quatro P1. O Codex apontou mais dois problemas. Cada um foi
**reproduzido por um teste de regressão antes da correção** e corrigido em seguida.

### 8.1 Reprodução antes das correções (verificado)

Os testes novos rodaram contra o código do commit `8c13032`, sem nenhuma correção aplicada:

| arquivo | resultado antes | os que passaram |
| --- | --- | --- |
| `packages/log-ingest/test/review-c02-1.test.ts` (27 testes na época) | **24 falharam**, 3 passaram | os 3 controles: pasta irmã `..state` aceita, linha estrangeira dentro da janela, *append* durante a leitura |
| `apps/collector/test/logs-review.test.ts` | **9 de 9 falharam** | — |

Exemplos do que falhava: com o código antigo, a segunda execução da CLI depois de um stdout perdido devolvia
`trades: []` (evento perdido); `start A/s1` + janela depois de `loaded A/s2` e de um reinício era aceito; uma
junction para a pasta do log passava pela guarda; uma reescrita do mesmo tamanho no meio da leitura era entregue;
`AURORA-X4|v1|constructor` derrubava o lote com `TypeError`.

### 8.2 Correções

| item | problema | correção | testes |
| --- | --- | --- | --- |
| **P0** entrega | checkpoint gravado antes do stdout; um crash ou falha numa passada seguinte perdia eventos, quarentena e lacunas | outbox durável dentro do checkpoint (`DeliveryOutboxConsumer`), entregas com `seq`, `--ack` explícito, contrapressão (`--max-pending`) | stdout perdido, falha antes da saída, falha na 2ª passada (`--max-records 4`), fluxo de ACK, ACK além do último `seq`, contrapressão |
| **P0** linhagem | `TradeLedger` novo por execução; sessão antiga e sessão de outra campanha aceitas depois de reinício | linhagem no checkpoint, `restoreLineage` ao restaurar, `declareSession` na linha `start`; entrega de controle `session-reload` | 3 + 3 cenários de reinício, CLI entre execuções, sessão sem trades, `ledger-lineage.test.ts` (5) |
| **P1** janelas | linha ruim dentro da janela ia para a quarentena sozinha, e a janela era aceita se `count` batesse com o resto | janela inteira em `window-corrupt`; só o prefixo assentado é publicado | 4 corrupções com `count` coincidente, UTF-8 inválido, linha grande demais, linha estrangeira (controle), janela parcial e replay, lacuna antes de janela aberta |
| **P1** caminhos | `path.resolve` sem `realpath`; `startsWith('..')`; rotação não conferida | caminho físico + léxico, comparação por segmento, sem diferenciar maiúsculas no Windows, `rotatedPaths` recusados na pasta de estado | alias para a pasta do log (dois sentidos), alias para subpasta de repositório, alias no repositório apontando para fora, `..state` dentro e irmã, rotação por alias |
| **P1** concorrência | dois coletores no mesmo checkpoint sobrescreviam um ao outro | lock `O_EXCL` com token; `revision` + comparação byte a byte (`CHECKPOINT_CONFLICT`); `commit` exige `load` | segundo coletor recusado, lock abandonado (`stale`, `--break-stale-lock`, arquivo preservado), escrita concorrente sem lock, `follow` segura o lock, CLI com lock vivo → exit 3 |
| **P1** reescrita | só o tamanho final era conferido | segunda leitura com sha256 do trecho e reconferência das âncoras | mesmo tamanho, truncado e regravado maior, reescrita antes do offset, *append* (controle) |
| Codex | `kind in REQUIRED` aceitava propriedades herdadas | `Object.hasOwn` | `constructor`, `toString`, `__proto__`, `hasOwnProperty`; lote continua |
| Codex | aliases antes das guardas | mesma correção do P1 de caminhos | idem |

### 8.3 Mudanças de contrato (intencionais)

- `aurora-x4.log-checkpoint/0.2` (campo `revision`) e `aurora-x4.log-ingest-result/0.2` (`deliveries`, `lastSeq`,
  `ackedThrough`, `backpressure`). Um checkpoint 0.1 é recusado: o C02.1 não foi homologado, então não há estado
  0.1 a migrar.
- Novos códigos `CHECKPOINT_LOCKED` e `CHECKPOINT_CONFLICT`; novo motivo de quarentena `window-corrupt`.
- `TradeLedger` ganhou `declareSession`, `lineage`, `restoreLineage` e `statusOf`, todos aditivos.
  `trade-event/0.1` não mudou.
- Testes antigos com expectativa alterada **de propósito**, cada um anotado no próprio teste:
  - a segunda execução da CLI reentrega até o ACK (antes, não reentregava);
  - trade de outra leitura ou fora do intervalo agora invalida a janela inteira (antes: só a linha);
  - a linha `session start` de uma sessão antiga ou de outra campanha também vai para a quarentena;
  - o checkpoint corrompido é copiado, não movido, e só antes do commit que o substitui;
  - `commit` exige `load` antes.

### 8.4 Mutação (verificado)

Script local, que aplica um mutante por vez e espera que a suíte relacionada falhe:

- **31 mutantes sobre as correções:** na primeira rodada, 26/31 foram mortos. Os 5 sobreviventes revelaram testes
  que faltavam:
  - prefixo não assentado com lacuna;
  - trade duplicado entregue de novo;
  - `revision` inválida com checksum válido;
  - reescrita antes do offset durante a leitura;
  - `follow` sem lock.

  Os testes foram acrescentados e a segunda rodada deu **31/31**.
- **18 mutantes originais do C02.1:** **18/18**. O mutante da guarda de repositório foi atualizado para o código
  novo; ele sobreviveu até entrar o teste "alias dentro do repositório apontando para fora".

### 8.5 Verificação local (verificado)

`pnpm check` com exit 0: lint, typecheck, 22 arquivos e 294 testes, build. O passo de *smoke* da CLI na CI foi
atualizado (entrega, reentrega sem ACK, `--ack 1`, nada pendente depois) e executado localmente com os mesmos
comandos.

### 8.6 Restrições que continuam valendo (critérios para o C02.2)

- `--synthetic` é declaração do operador. O código não distingue um log real de um sintético no mesmo formato, e
  a regra de não apontar para logs reais é operacional.
- Consistência da leitura: o que a seção "Mudança durante a leitura" do contrato descreve, nada além. Uma troca que
  restaure os mesmos bytes antes da segunda leitura, e bytes fora das âncoras, não são reconferidos.
- Guardas de caminho valem no momento da abertura (TOCTOU declarado).
- Sem lock, a detecção de conflito tem uma janela de corrida antes do rename; o lock é a garantia.
- Nada sobre bloqueio de arquivo no Windows com o jogo gravando é afirmado. Isso continua a ser medido no C02.2
  (R1/R9), que depende de autorização do PO.
- Exactly-once não é prometido. Deduplicação entre execuções e rollback de eventos já exportados são do
  consumidor persistente (C03), que recebe `session-reload` como evento de controle.

### 8.7 CI (verificado)

Execução 12 do workflow CI (id 49040554938), no commit `7e632b2`: **4/4 jobs com sucesso**.

| job | resultado | `pnpm test` | *smoke* da CLI com log sintético (entrega, reentrega sem ACK, `--ack`) |
| --- | --- | --- | --- |
| check (ubuntu-latest, node 22) | success | success | success |
| check (ubuntu-latest, node 24) | success | success | success |
| check (windows-latest, node 24) | success | success | success |
| no-sensitive-files | success | — | — |

Instalação limpa: um clone de `7e632b2` numa pasta temporária fora de qualquer repositório, com
`pnpm install --frozen-lockfile --offline` (exit 0) e `pnpm check` (exit 0; 22 arquivos, 294 testes). O commit
seguinte só acrescenta esta seção (documentação) e roda a CI de novo.

## 9. Homologação com restrições (Aurora, PR #6)

A Aurora conferiu o head `c810bef` e a CI 49041712964 (4/4) e fez revisão estática de outbox, CLI, loop, telemetry,
checkpoint-store e trechos do tailer e do lines. Os 294 testes e os 49 mutantes são evidência reportada por mim; ela
não os reexecutou.

**C02.1 homologado com restrições** para logs sintéticos, em ambiente local confiável, com um escritor e checkpoint
íntegro. O merge foi autorizado depois dos ajustes documentais, com CI verde e sem alterações funcionais adicionais.

Ajustes feitos (somente documentação e texto de ajuda; nenhuma mudança de comportamento):

| restrição | onde ficou registrada |
| --- | --- |
| ACK cumulativo, enviado só depois de o consumidor persistir os efeitos; durabilidade contra falha de processo, não queda de energia | contrato (restrições 1–2 e *Entrega*), ADR 0008, README, ajuda da CLI |
| reset recomeça o `seq` em 1; não usar com consumidor ou ACKs anteriores; identidade de época/fluxo antes do C03 | contrato (restrição 3 e checkpoint), ADR 0008, README, ajuda |
| `--break-stale-lock` é manutenção exclusiva; sem lock, digest é detecção best effort, não CAS | contrato (restrição 4 e escritor único), ADR 0008, README, ajuda |
| `maxPending` é limiar entre lotes; limitar bytes e linhagem (restauração recusa > 100 000 sessões, gravação não limita); guardas não são sandbox | contrato (restrições 5–6), ADR 0008, README |
| logs reais, rotação real, consistência absoluta, compatibilidade do protocolo, Windows e `modified` não homologados; C03 só depois do C02.2 ou de replanejamento formal | contrato (restrição 7), ADR 0008, README, matriz |

O ADR 0008 passou a **aceito com restrição**. A issue #5 continua aberta. O C02.2 não começa sem autorização
expressa do PO.

Pendências registradas para antes de uso contínuo ou do C03 (não implementadas aqui, por determinação da
homologação):

- identidade de época/fluxo no ACK e nas entregas, com testes de ACK atrasado e de reset;
- quebra de lock com exclusão mútua real;
- limite de bytes do outbox e limite de linhagem compatível entre gravação e restauração.

## 10. Revisão final do protocolo do C02.2 (não executado)

`docs/c02-2-protocolo-experimental.md` foi revisado para a decisão do PO. Entraram dependências com um gate de
versão, instalação manual registrada, isolamento da campanha, backup com manifesto, rollback em níveis com gatilhos
e ensaio obrigatório, critérios de segurança e opções de autorização por fase. A revisão também corrige três pontos
da versão anterior:

- ela apontava o coletor para um log real com `--synthetic`;
- tratava o tail com o jogo aberto como parte do R1;
- presumia que uma conta Windows separada isolava os mods.

**Nada foi executado:** nenhuma extensão instalada, nenhum parâmetro de jogo, nenhum log real aberto, nenhum save
ativo lido. O C02.2 aguarda a autorização expressa do PO.

### 10.1 Aprovação do protocolo e autorização

- **Autorização do PO:** issue #5, comentário 7662366635. Ela cobre instalação experimental das dependências,
  configuração do jogo, R1/R7/R9 e telemetria real em campanha descartável ou separada.
- **Aprovação da Aurora** (PR #7): **opção 3** (fases 0 a 6 e R1.6), condicionada aos gates técnicos.

Ajustes pedidos e incorporados ao protocolo:

- isolamento A, ou B com isolamento efetivo; C não aprovada; nada de mover saves principais ou alterar as
  sincronizações da conta principal sem confirmação específica;
- campanha nova em todas as fases;
- R9 com linha de base sem leitor e amostra de durações; cópia de arquivo ativo só como exceção experimental na
  campanha descartável; sem Volume Shadow Copy e sem privilégio de administrador;
- R1.6 depois da fase 4 e antes da remoção, com PR de transporte e sonda revisado antes;
- gate de licença e inspeção dos artefatos;
- `modified` por fase;
- restauração final obrigatória em qualquer desfecho (achado P2 do Codex no PR #7).
