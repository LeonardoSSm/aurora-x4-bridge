# Contratos de ingestão de logs — C02.1

**Status:** especificação e implementação de referência (`packages/contracts/src/log.ts`,
`packages/log-ingest`), testadas **somente com logs sintéticos**. Nenhum log real do jogo foi aberto. O formato do
log real, a disponibilidade da Extra UI API e da Lua Log API nesta build e o comportamento do jogo ao gravar o log
são desconhecidos até o C02.2 (R1), que depende de autorização expressa do PO.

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

### Checkpoint — `aurora-x4.log-checkpoint/0.1`

Um arquivo `<logicalName>.checkpoint.json` na pasta de estado. Ele guarda a posição de leitura (`tail`) e o estado
do consumidor (`consumer`), gravados juntos e de forma atômica: temporário com `O_EXCL`, `fsync`, rename.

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
arquivo ruim é movido para `.corrupt-<data>`, nunca apagado, e uma lacuna `checkpoint-reset` é registrada.

A pasta de estado é recusada quando é relativa, quando fica dentro de um repositório Git, ou quando contém a pasta
do log ou está dentro dela. A recusa acontece antes de criar qualquer diretório.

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

Os trades só chegam ao ledger como janela completa (`window-begin`, trades, `window-end` com `count` certo). Assim,
a numeração `occurrence` do `trade-event/0.1` é feita sobre uma leitura inteira da fonte, como o contrato exige.
Enquanto uma janela está aberta, o checkpoint para antes do `window-begin`, e a próxima leitura a recomeça inteira.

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
- O vínculo é guardado no checkpoint junto com a posição, então um reinício continua com ele.

### Quarentena — `QuarantineEntry`

Toda linha rejeitada vira uma entrada com `lineId`, `generation`, `byteOffset`, `reason` e `detail`. Nada é
descartado em silêncio. Os motivos:

- **Bytes e forma da linha:** `invalid-utf8`, `oversized`, `marker-unexpected-position`, `unknown-version`,
  `unknown-kind`, `malformed-field`.
- **Vínculo e janela:** `session-unknown`, `trade-outside-window`, `window-mismatch`, `incomplete-window`,
  `window-too-large`, `count-mismatch`.
- **Recusados pelo ledger:** `stale-session` e `campaign-mismatch`, o que inclui `MIXED_CAMPAIGNS`.

## Entrega

**Pelo menos uma vez.** O consumidor confirma um prefixo do lote (`settled`) e devolve seu estado. O checkpoint é
gravado depois desse prefixo, junto com o estado. Os casos de crash:

| Crash | Efeito |
| --- | --- |
| antes de processar | o lote volta igual (mesmos `lineId`) |
| depois de processar, antes de gravar | o lote volta; o ledger conta duplicatas por `eventId` |
| durante a gravação (temporário escrito, rename não feito) | vale o checkpoint anterior; o lote volta |
| depois de gravar | nada volta |

Exactly-once **não** é prometido. Ele exigiria os efeitos do consumidor e o checkpoint num mesmo armazenamento
atômico (C03). Na CLI, o ledger vive só durante a execução. Por isso, depois de uma falha, o consumidor de
`trades` precisa deduplicar por `eventId`.

## Resultados

- `aurora-x4.log-ingest-result/0.1` (`LogIngestResult`): `transport: "synthetic"`, `evidence: "synthetic"`,
  `protocolStatus`, `fileState` (`ok` · `missing` · `changed-during-read`), `committedOffset`, `generation`,
  `binding`, `stats`, `gaps`, `quarantine`, `trades`.
- `aurora-x4.log-command-result/0.1`: envelope da CLI (`ok`, `passes`, `result` ou `error`).

`transport: "game-log"` existe no tipo para o C02.2, mas é recusado com `TRANSPORT_NOT_HOMOLOGATED`.
