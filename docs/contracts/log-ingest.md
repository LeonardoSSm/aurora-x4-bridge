# Contratos de ingestão de logs — C02.1

**Status:** especificação e implementação de referência (`packages/contracts/src/log.ts`,
`packages/log-ingest`), testadas **somente com logs sintéticos**. Nenhum log real do jogo foi aberto. O formato do
log real, a disponibilidade da Extra UI API e da Lua Log API nesta build e o comportamento do jogo ao gravar o log
são desconhecidos até o C02.2 (R1), que depende de autorização expressa do PO.

**Revisão 0.2 (revisão da Aurora no PR #6):** entrega durável com ACK explícito, linhagem de sessões persistida,
janelas invalidadas por inteiro, guardas de caminho pelo caminho físico, escritor único com detecção de conflito e
verificação de reescrita durante a leitura. Os schemas do checkpoint e do resultado passaram a `0.2`; um checkpoint
`0.1` é recusado como corrompido (não há migração: o C02.1 nunca foi homologado, então não existe estado 0.1 a
preservar).

## Restrições da homologação (Aurora, PR #6)

O C02.1 está homologado **com restrições**, só para **logs sintéticos**, em ambiente local confiável, com **um
escritor** e checkpoint íntegro. Valem para todo o resto deste documento:

1. **ACK é cumulativo.** `--ack N` confirma todas as entregas até `N`. Ele só pode ser enviado depois que o
   consumidor persistiu **todos** os efeitos até `N`.
2. **Durabilidade comprovada é contra falha de processo**, não contra queda de energia. O arquivo temporário recebe
   `fsync`, mas o diretório não, e isso não equivale a um `fsync` do diretório em todos os sistemas.
3. **`seq` só é único dentro de um mesmo checkpoint.**
   - Um reset (`--reset-corrupt-checkpoint`) recomeça em `nextSeq = 1` e pode reutilizar números de um fluxo
     anterior. Um ACK antigo, atrasado, poderia então eliminar entregas novas.
   - Não use reset se já existe consumidor ou ACK anterior. A recuperação é só em manutenção exclusiva, com um novo
     identificador de fluxo ou checkpoint (`--logical-name` ou pasta de estado novos) e reconciliação explícita.
   - Não deduplique por `seq` globalmente.
   - Antes do consumidor persistente (C03), uma identidade de época ou fluxo precisa entrar no ACK e nas entregas,
     com testes de ACK atrasado e de reset.
4. **Quebrar lock abandonado é manutenção exclusiva.**
   - Duas recuperações concorrentes podem trocar o lock entre a leitura e o rename, então **não há exclusão mútua**
     nesse cenário.
   - Não use `--break-stale-lock` com outra instância iniciando. O mecanismo precisa ser fortalecido antes de
     qualquer operação automatizada.
   - Sem lock, a comparação de digest é **detecção best effort, não um CAS atômico**.
5. **`maxPending` é um limiar de contrapressão entre lotes, não um teto rígido.** O lote que já está em
   processamento pode ultrapassá-lo. Bytes do outbox e tamanho da linhagem precisam de limite antes de uso contínuo.
   Hoje a gravação não limita a linhagem, mas a restauração recusa mais de 100 000 sessões: um checkpoint com mais
   que isso seria gravado e depois recusado como corrompido.
6. **Guardas de caminho não são sandbox.** Use diretórios confiáveis, sem aliases mutáveis.
7. **Continuam NÃO homologados:**
   - rotação e logs reais;
   - consistência absoluta;
   - compatibilidade do protocolo `AURORA-X4|v1`;
   - comportamento no Windows com o jogo gravando;
   - efeito sobre `modified`.

   Nenhuma leitura de arquivo ativo e nenhum mod. Deduplicação persistente, rollback de eventos já exportados e
   cobertura de janelas ficam para o C03, somente depois do C02.2 ou de uma decisão formal de replanejamento.

São três camadas, que não se confundem:

| Camada | Identidade | Pergunta que responde |
| --- | --- | --- |
| Física (linha do arquivo) | `lineId` | "estes bytes, nesta posição, deste arquivo, já foram entregues?" |
| Protocolo (linha do mod) | `AURORA-X4\|v1\|…` | "esta linha é nossa, bem formada e de uma versão conhecida?" |
| Semântica (trade) | `eventId` do `trade-event/0.1` | "este trade já existe no ledger?" |

Uma linha relida depois de um crash tem o mesmo `lineId` e gera o mesmo `eventId`. Dois trades idênticos no mesmo
instante são duas linhas físicas diferentes e dois eventos (`occurrence` 0 e 1). Uma janela relida que repete
trades já vistos gera linhas físicas novas, mas os mesmos `eventId`: o ledger as conta como duplicatas.

## Camada física

### Identidade do arquivo — `LogFileIdentity`

| Campo | Regra |
| --- | --- |
| `dev`, `ino`, `birthtimeNs` | de `fstat` em bigint (no Windows, `ino` é o file index do NTFS) |
| `confidence` | `strong` quando `ino ≠ 0`; `weak` quando o sistema não informa inode |
| `fileKey` | `dev:ino:birthtimeNs` (forte) ou `weak:dev:birthtimeNs` |

`birthtimeNs` só é comparado quando os dois lados o informam: o *tunneling* de nomes do NTFS pode dar a um arquivo
novo a data de criação do antigo, então ela sozinha nunca prova continuidade. Com identidade fraca, a continuidade
depende das âncoras de conteúdo.

### Registro — `LogRecord`

| Campo | Regra |
| --- | --- |
| `lineId` | `sha256(fileKey ␟ byteOffset ␟ sha256(bytes da linha))`; linha acima do limite: `sha256(fileKey ␟ byteOffset ␟ oversized ␟ byteLength)` |
| `generation` | começa em 1; sobe a cada truncamento, regravação ou rotação |
| `byteOffset`, `byteLength` | bytes, incluindo o terminador (`LF` ou `CRLF`) |
| `text` | UTF-8 estrito, sem terminador; `null` quando `status ≠ ok` |
| `status` | `ok` · `invalid-utf8` · `oversized` (linha acima de `maxLineBytes`; nunca é acumulada em memória) |
| `unterminated` | `true` só para a última linha sem terminador de um arquivo rotacionado e drenado |
| `endAnchor` | sha256 dos até 64 bytes antes do fim da linha |
| `headAnchor` | sha256 da primeira linha (até 4 KiB), quando a linha começa no offset 0 |

Regras de corte: só linhas completas são consumidas. Um `CR` sozinho é conteúdo. O BOM só é removido no offset 0.
Um caractere UTF-8 cortado entre chunks ou entre leituras é decodificado inteiro quando o resto chega.

### Checkpoint — `aurora-x4.log-checkpoint/0.2`

Um arquivo `<logicalName>.checkpoint.json` na pasta de estado. Ele guarda a posição de leitura (`tail`) e o estado
do consumidor (`consumer`), gravados juntos e de forma atômica: temporário com `O_EXCL`, `fsync`, rename. Na CLI,
`consumer` contém o vínculo, a linhagem de sessões e o outbox de entregas (ver *Entrega*): tudo o que precisa
sobreviver a um reinício está no mesmo arquivo e muda na mesma gravação.

`revision` começa em 1 e sobe 1 a cada gravação.

| Campo de `tail` | Regra |
| --- | --- |
| `file`, `generation` | arquivo e geração do último registro confirmado |
| `offset` | byte seguinte ao último registro **confirmado pelo consumidor**, sempre no início de uma linha |
| `lastObservedSize` | maior tamanho visto nessa geração (base dos limites inferiores das lacunas) |
| `anchor` | âncora dos bytes antes do `offset` |
| `firstLine` | âncora da primeira linha do arquivo |
| `skipping` | início de uma linha acima do limite que ainda não terminou |

`checksum` é o sha256 do JSON canônico (chaves ordenadas) sem o próprio campo. Um checkpoint que não confere, que não
é JSON, que tem schema desconhecido ou campos inválidos é **corrompido**: a ingestão para (`CHECKPOINT_CORRUPT`).
Recomeçar exige uma decisão explícita (`onCorruptCheckpoint: 'reset'`, ou `--reset-corrupt-checkpoint` na CLI). O
arquivo ruim é **copiado** para `.corrupt-<data>` imediatamente antes da primeira gravação que o substitui (se nada
for gravado, ele fica onde está e a próxima execução decide de novo); nunca é apagado. Uma lacuna `checkpoint-reset`
é registrada. Entregas pendentes do checkpoint corrompido não são recuperáveis; a lacuna diz isso. O outbox recomeça em
`seq` 1: **não use reset com consumidor ou ACKs anteriores** (restrição 3).

#### Escritor único e conflito

- **Lock:** `<logicalName>.lock`, criado com `O_EXCL`, com `pid`, `hostname`, um token aleatório e a hora. A CLI
  e `follow` o seguram durante toda a execução. Um segundo coletor recebe `CHECKPOINT_LOCKED` (exit 3) e não lê
  nada. A liberação só remove o lock se o token for o seu.
- **Lock abandonado:** quando o processo dono não existe mais **neste computador**, o erro traz `stale: true`. Ele só
  é quebrado por decisão explícita (`--break-stale-lock`), e o arquivo antigo é movido para `.lock.stale-<data>`.
  Lock de outro computador nunca é considerado abandonado (não há como verificar). A saída da CLI não traz o nome do
  computador, só `sameHost`. Quebrar o lock é **manutenção exclusiva**: duas recuperações simultâneas podem trocar
  o lock entre a leitura e o rename, e não há exclusão mútua nesse caso (restrição 4).
- **Detecção sem lock:** `commit` exige um `load` antes e confere, antes e depois de escrever o temporário, que o
  arquivo no disco é byte a byte o que foi lido. Se mudou, falha com `CHECKPOINT_CONFLICT` e não grava. Entre a última
  conferência e o rename ainda existe uma janela de corrida: é detecção **best effort**, não um CAS atômico. Use o
  lock.

#### Pasta de estado

Recusada (`STATE_DIR_REFUSED`, antes de criar qualquer diretório) quando:

- é relativa;
- fica dentro de um repositório Git;
- contém a pasta do log ou está dentro dela;
- contém algum caminho de rotação informado.

Cada regra é conferida duas vezes: no caminho léxico e no **caminho físico**, que é o `realpath` do ancestral
existente mais próximo seguido dos segmentos que ainda não existem. Assim, symlinks e junctions não contornam a
recusa em nenhum sentido. A comparação é por segmento (`..estado` é um nome comum, não "pai") e não diferencia
maiúsculas no Windows.

Limite declarado: a conferência acontece na abertura. Um alias criado ou trocado depois disso (TOCTOU) não é detectado.

### Lacunas — `LogGap`

| `kind` | Quando | `exact` |
| --- | --- | --- |
| `truncated` | mesmo arquivo, tamanho menor que o `offset` | `false`: bytes escritos e truncados entre duas leituras são desconhecidos |
| `rewritten` | mesmo arquivo, tamanho ≥ `offset`, mas as âncoras não conferem (truncado e regravado além do offset; ou identidade fraca com conteúdo diferente) | `false` |
| `rotated-drained` | o caminho aponta para outro arquivo, e o antigo foi achado num caminho de rotação informado e lido até o fim | `true`, `bytesLowerBound = 0` |
| `rotated-unread` | o caminho aponta para outro arquivo, e o antigo não foi achado | `false` |
| `checkpoint-reset` | checkpoint corrompido descartado por decisão explícita | `false` |

`bytesLowerBound` é o mínimo que se sabe ter ficado sem leitura (`lastObservedSize − offset`). O valor real pode
ser maior.

Caso indetectável, declarado e testado: arquivo truncado e regravado com bytes **idênticos** até o `offset`. A
leitura continua como se nada tivesse acontecido.

#### Mudança durante a leitura — `fileState: changed-during-read`

Uma leitura só é entregue se o arquivo não mudou enquanto ela acontecia:

1. a identidade do caminho e a do descritor aberto precisam coincidir;
2. depois de ler, o trecho lido é lido de novo e o sha256 precisa ser igual (pega reescrita do mesmo tamanho, e
   truncamento seguido de crescimento, no meio da leitura);
3. ao continuar de um checkpoint, as âncoras anteriores ao `offset` são conferidas de novo depois da leitura;
4. o tamanho final não pode ser menor que o que foi lido.

Na dúvida, o resultado é descartado inteiro (nenhum registro, checkpoint intocado) e a próxima leitura decide.
Um *append* durante a leitura não é mudança. O custo é ler duas vezes cada lote (limitado por `maxBatchBytes`).

Limites declarados: uma mudança que termine antes da segunda leitura e restaure os mesmos bytes é invisível, e bytes
fora das âncoras (64 bytes antes do `offset`, 4 KiB do início) não são reconferidos. Não há garantia de consistência
absoluta. Também não se afirma nada sobre bloqueio de arquivo no Windows com o jogo gravando: isso só será medido no
C02.2.

O arquivo rotacionado só é procurado nos caminhos informados (`rotatedPaths`, `--rotated`). Ele é reconhecido pela
identidade **e** pelas âncoras, nunca pelo nome.

## Camada de protocolo — `AURORA-X4|v1` (proposto, não verificado)

Formato **proposto** para as linhas que um mod próprio escreveria via Lua Log API (R2, C02.2). Nenhum mod existe e
nenhuma linha real foi observada. O resultado sempre traz `protocolStatus: "proposed-unverified"`.

```
AURORA-X4|v1|<kind>|<chave>=<valor>|…
```

A linha pode começar pelo marcador ou pelo prefixo documentado da Lua Log API (`[UI     ] <tempo> [INFO   ] `).
O marcador em qualquer outra posição vai para a quarentena. Chaves `[a-z]{1,16}`; valores `[A-Za-z0-9_.:-]{0,128}`;
campos obrigatórios exatos, sem extras e sem repetição.

| `kind` | Campos | Notas |
| --- | --- | --- |
| `session` | `campaign`, `session`, `event` (`start` \| `loaded`), `t` | única fonte de campanha e sessão; `loaded` aplica o `reload` do ledger em `t` |
| `window-begin` | `read`, `from`, `to` | abre a releitura de `GetEconomyTradeLog` entre `from` e `to` (inclusive) |
| `trade` | `read`, `t`, `ware`, `buyer`, `seller`, `price`, `amount` | `price` em centavos (R10 da matriz); `buyer`/`seller` decimais, `0` vira `null` |
| `window-end` | `read`, `count` | `count` precisa bater com os trades recebidos |
| `status` | livres | informativo (ex.: `tradelog=unavailable`) |

Tempos aceitam decimais e viram ms inteiros sem ponto flutuante (`29205.477` → `29205477`).

Eventos de save e de fim de sessão (citados no R5) **não** estão no v1. Eles só serão definidos depois que o R1
mostrar o que o jogo e as APIs expõem de fato. Nenhum campo é inventado antes disso.

### Janelas

Os trades só chegam ao ledger como janela completa **e íntegra** (`window-begin`, trades, `window-end` com `count`
certo). Assim, a numeração `occurrence` do `trade-event/0.1` é feita sobre uma leitura inteira da fonte, como o
contrato exige.

Uma janela é corrompida, e vai **inteira** para a quarentena com `window-corrupt` (begin, todas as linhas e end),
quando aparece dentro dela qualquer uma destas:

- linha com UTF-8 inválido ou acima do limite;
- linha do protocolo malformada, de versão ou tipo desconhecido, ou com o marcador fora de posição;
- trade de outra leitura (`read` diferente) ou com instante fora de `[from, to]`;
- `window-end` de outra leitura.

Isso vale mesmo que `count` bata com o subconjunto válido. Linhas estrangeiras legítimas (UTF-8 válido, sem o
marcador) dentro da janela continuam sendo só contadas e não a invalidam.

Enquanto uma janela está aberta, o checkpoint para antes do `window-begin` e a próxima leitura a recomeça inteira.
**Nada do trecho não assentado é publicado**: nem quarentena, nem lacuna. A decisão sobre a janela sai uma única vez,
quando ela fecha.

## Camada semântica

`TelemetryIngestor` monta `TradeObservation` (sem `source`; o contrato não tem esse campo) e chama
`TradeLedger.ingest` com o envelope `source: "extra-ui-api-tradelog"`. É o valor que o `trade-event/0.1` já define
para essa fonte. **Correção do texto da issue #5:** o R5 falava em `TradeObservation` com `source: live`, mas esse
campo e esse valor não existem no contrato, que não foi alterado.

### Vínculo de campanha e sessão

- Vem **só** de uma linha `session` explícita, na mesma geração do mesmo arquivo.
- Uma geração nova (truncamento, regravação, rotação) esquece o vínculo.
- Trades sem vínculo vão para a quarentena com `session-unknown`.
- O nome do arquivo de log nunca é usado. Um arquivo chamado `campaign=X session=Y.txt` não vincula nada; há teste.
- Uma linha `session start` também registra a sessão no ledger, com as mesmas verificações da ingestão. Uma sessão
  já substituída por `loaded`, ou declarada antes em outra campanha, vai para a quarentena (`stale-session` ou
  `campaign-mismatch`), e as janelas dela também.
- O vínculo e a **linhagem** (campanha de cada sessão e quais foram substituídas por `loaded`) são guardados no
  checkpoint junto com a posição. Um processo novo restaura os dois (`TradeLedger.restoreLineage`), então continua
  recusando sessão antiga e sessão de outra campanha. Uma linhagem que contradiz o ledger em memória dá
  `CHECKPOINT_MISMATCH`; uma linhagem ausente ou malformada dá `CHECKPOINT_CORRUPT`. Limite: 100 000 sessões por
  checkpoint.

### Quarentena — `QuarantineEntry`

Toda linha rejeitada vira uma entrada com `lineId`, `generation`, `byteOffset`, `reason` e `detail`. Nada é
descartado em silêncio. Os motivos:

- **Bytes e forma da linha:** `invalid-utf8`, `oversized`, `marker-unexpected-position`, `unknown-version`,
  `unknown-kind`, `malformed-field`.
- **Vínculo e janela:** `session-unknown`, `trade-outside-window`, `window-mismatch`, `incomplete-window`,
  `window-too-large`, `count-mismatch`, `window-corrupt`.
- **Recusados pelo ledger:** `stale-session` e `campaign-mismatch`, o que inclui `MIXED_CAMPAIGNS`.

## Entrega

**Pelo menos uma vez, até o ACK.** Dois níveis:

1. **Leitura → consumidor interno.** O consumidor confirma um prefixo do lote (`settled`) e devolve seu estado. O
   checkpoint é gravado depois desse prefixo, junto com o estado.
2. **Consumidor interno → consumidor externo (outbox).** Os efeitos do prefixo assentado viram **entregas numeradas**
   (`seq` 1, 2, 3…, nunca repetido **dentro do mesmo checkpoint**; ver restrição 3) num outbox que faz parte do estado do consumidor. Elas são gravadas na mesma
   escrita atômica do checkpoint que passa pelas linhas delas. Entregas são de quatro tipos, em ordem de log:
   `trade` (evento que ficou ativo agora, novo ou revivido), `quarantine`, `gap` e `session-reload` (controle:
   o consumidor externo precisa saber que, a partir dali, eventos já exportados daquela campanha com instante
   posterior a `loadedGameTimeMs` deixaram de valer).

**Escrever no stdout não é ACK.** Toda execução da CLI emite **todas** as entregas pendentes, e elas continuam
pendentes até o consumidor externo confirmar com `--ack <seq>`. O ACK é **cumulativo** (confirma até `seq`,
inclusive) e só pode ser enviado depois que o consumidor persistiu todos os efeitos até ali. Esse modo não lê o log.
Um ACK além do último `seq` emitido é recusado (`USAGE`). Com `maxPending` entregas pendentes, a próxima leitura não
acontece (`backpressure: true`) até chegar um ACK. É um limiar entre lotes, não um teto: o lote em andamento pode
ultrapassá-lo.

"Gravado" quer dizer: sobrevive a uma falha do **processo**. Queda de energia não está coberta (restrição 2).

| Crash | Efeito |
| --- | --- |
| antes de processar | o lote volta igual (mesmos `lineId`) |
| depois de processar, antes de gravar | o lote volta; o ledger conta duplicatas por `eventId` |
| durante a gravação (temporário escrito, rename não feito) | vale o checkpoint anterior; o lote volta |
| depois de gravar, antes de emitir no stdout | as entregas estão no outbox e saem na próxima execução |
| depois de emitir, antes do ACK | as entregas saem de novo (mesmo `seq`) |
| falha numa passada posterior da mesma execução | as passadas anteriores já gravaram suas entregas; nada se perde |
| depois do ACK | nada volta |

Duplicatas são esperadas e identificáveis: mesmo `seq` no outbox do **mesmo checkpoint**; trades com o mesmo
`eventId`. Exactly-once
**não** é prometido. Na CLI, o ledger vive só durante a execução (a linhagem é persistida; os eventos não), então
deduplicação entre execuções por `eventId` é tarefa do consumidor persistente (C03). Desfazer eventos **já
exportados** depois de um `loaded` também é dele: a entrega `session-reload` é o evento de controle durável que
permite isso.

## Resultados

- `aurora-x4.log-ingest-result/0.2` (`LogIngestResult`): `transport: "synthetic"`, `evidence: "synthetic"`,
  `protocolStatus`, `fileState` (`ok` · `missing` · `changed-during-read`), `committedOffset`, `generation`,
  `binding`, `stats` (só desta execução), `deliveries` (todas as pendentes), `lastSeq`, `ackedThrough`,
  `backpressure`. Os campos `gaps`, `quarantine` e `trades` da 0.1 foram substituídos por `deliveries`.
- `aurora-x4.log-command-result/0.1`: envelope da CLI (`ok`, `passes`, `result` ou `error`). Códigos novos:
  `CHECKPOINT_LOCKED` e `CHECKPOINT_CONFLICT` (exit 3).

**Transporte `game-log` recusado.** `transport: "game-log"` existe no tipo para o C02.2, mas é recusado com
`TRANSPORT_NOT_HOMOLOGATED`. `--synthetic` é uma **declaração do operador**, não prova de origem: o código não tem
como distinguir um arquivo sintético de um log real com o mesmo formato. O que a CLI garante é que o resultado é
sempre marcado `evidence: "synthetic"` e nunca vale como evidência do jogo.
