# Evidências do C01

Issue #3. Executora: Helena (Claude Code). Data: 2026-12-12.
Ambiente: Windows 11 Pro, Node 24.14.0, pnpm 9.15.9, X4: Foundations 9.00 (build 634655) em execução durante parte
do trabalho.

Legenda: **verificado** = executado com o resultado abaixo · **não verificado** = não foi possível executar ·
**pendente** = depende de decisão ou de ação fora deste ciclo.

## 1. Verificações do repositório (verificado)

| comando | resultado |
| --- | --- |
| `pnpm lint` | 0 problemas |
| `pnpm typecheck` | 0 erros |
| `pnpm test` | 11 arquivos, 150 testes, todos passando |
| `pnpm build` | ok |
| instalação limpa (`git clone` + `pnpm install --frozen-lockfile` + `pnpm check`) | ver seção 7 |

Testes novos ou alterados, por requisito:

| req. | arquivo | o que prova |
| --- | --- | --- |
| R1 | `packages/save-reader/test/concurrency.test.ts` | ver a lista abaixo |
| R1 | `apps/collector/test/cli.test.ts` | ver a lista abaixo |
| R2 | `packages/save-reader/test/token-guard.test.ts` | ver a lista abaixo |
| R2 | `packages/save-reader/test/economy.test.ts` (limites) | cada coleção nova estoura com `LIMIT_EXCEEDED` e passa no limite exato; 1 milhão de entradas `cargo`/`tradeoffer` retém menos de 4 MB |
| R2 | `packages/save-reader/test/reader.test.ts` | 85 MB de XML: heap retido abaixo de 16 MB, e o event loop não fica bloqueado durante o parse |
| R3/R4 | `packages/save-reader/test/economy.test.ts` | ver a lista abaixo |
| R5 | `packages/save-reader/test/economy.test.ts` | ver a lista abaixo |
| R6 | `packages/contracts/test/regressions-c01.test.ts` | ver a lista abaixo |
| R6 | `packages/contracts/test/regressions-c00-review.test.ts` | o helper `eventWith` agora usa `'sellerId' in ids` (o `??` trocava `null` explícito pelo valor padrão) |

`concurrency.test.ts` (R1):

- append, truncamento (gz), substituição por rename e gravação no meio do arquivo durante a leitura, todos com o
  gancho determinístico `onProgress`, dão `SAVE_CHANGED_DURING_READ`;
- renomear o save aberto para outro nome e pôr um novo no lugar é permitido em todo SO e é detectado;
- `rename` + `unlink` durante o parse funcionam, e o resultado é a versão lida;
- um processo separado (`child_process`) grava o save durante a leitura e o substitui durante o parse;
- uma alteração entre o `stat` e a abertura é detectada (fase `abertura`);
- `SAVE_UNSTABLE`.

`cli.test.ts` (R1):

- `attempts`/`retried` na 1ª tentativa;
- retentativa com sucesso, usando a espera configurada;
- tentativas esgotadas, com `retried` = [1, 2, 3];
- `SAVE_UNSTABLE` com o padrão de 2000 ms;
- erros que não são de concorrência não são repetidos;
- `--trades`, `--money-log` e opções inválidas.

`token-guard.test.ts` (R2):

- limite exato e limite + 1 para tag, texto, comentário, CDATA e PI;
- `>` dentro de aspas, comentário, CDATA, PI ou subconjunto interno não encerra o token;
- tokens partidos em blocos de 1 e de 7 caracteres;
- custo linear com 2 milhões de `<`;
- integração com o leitor.

`economy.test.ts` (R3/R4):

- receita por nave, calculada à mão sobre `fixtures/synthetic-save-c01.xml`;
- zeros vs `null`;
- `otherAssets` e `unattributed`;
- janela e `trades_executed`;
- resumo do log `money` e as movimentações (`--money-log`), em que Σ delta = último saldo;
- `tradeentry` 1-based e alinhado ao grupo bruto;
- vínculo com owner que não é parte;
- 1º lançamento retido de cada owner sem saldo anterior conhecido (não vira receita);
- crédito fora da tolerância reprova o cross-check;
- delta desconhecido depois de saldo malformado;
- XML = GZIP;
- dedup no `TradeLedger` ao ler o mesmo save duas vezes.

`economy.test.ts` (R5):

- estação com módulos, plano e buildstorage;
- canteiro de obras (`state=construction`) fora de `stations_owned`;
- estações e buildstorage de NPC ignorados.

`regressions-c01.test.ts` (R6):

- uint64 em `buyerId` e `sellerId`: 1, 2^63, 2^64-1, `null` explícito, e recusa de 0, negativo, 2^64, zero à
  esquerda, número JS e ausência;
- `t == corte` continua ativo;
- reingestão reconcilia sem duplicar nem reviver;
- `STALE_SESSION`, inclusive com lote vazio, sem efeito no ledger;
- outra campanha não é afetada;
- códigos tipados.

### Mutações (verificado)

Script de rascunho (fora do repositório). Cada mutação edita o código-fonte, roda os testes do requisito e restaura
o arquivo byte a byte. **25 de 25 mutações foram mortas.**

| req. | mutação |
| --- | --- |
| R1 | desligar as verificações pós-leitura (descritor, caminho, byte além do fim, encolhimento) |
| R1 | desligar a identidade na abertura |
| R1 | desligar `minStableMs` |
| R1 | desligar a retentativa da CLI |
| R1 | não registrar as tentativas |
| R1 | fazer o parse com o arquivo ainda aberto |
| R2 | guarda de token desligada |
| R2 | guarda não chamada pelo leitor |
| R2 | `>` encerrando o token dentro de atributo, comentário, CDATA ou subconjunto interno (4 mutações) |
| R2 | `maxTrades` ignorado |
| R3 | delta após saldo malformado não anulado |
| R3 | `tradeLink` não marcado |
| R4 | `tradeentry` tratado como 0-based |
| R4 | índice calculado sobre os trades válidos em vez do grupo bruto |
| R4 | vínculo sem checar o owner |
| R4 | compra contada como venda |
| R4 | `unattributed` descartado |
| R4 | 1º delta assumindo saldo anterior 0 |
| R4 | diferença calculada contra o líquido total, em vez dos trades creditados |
| R4 | tolerância calculada pelo total de trades |
| R6 | sessão antiga aceita |
| R6 | corte inclusivo (`t >= corte`) |

As rodadas revelaram 5 sobreviventes, todos corrigidos com testes novos (o 5º foi a tolerância, que nenhum teste
reprovava):

- alteração entre `stat` e abertura;
- `>` isolado no meio do token (os testes antigos repetiam `v>`, o que não isolava o reset);
- `maxTrades` (a mutação do script estava errada);
- vínculo com owner que não é parte.

## 2. Problemas encontrados e corrigidos durante a implementação (verificado)

1. **O parse prendia o save aberto por cerca de 11 s.** No Windows, isso faz falhar um rename do jogo sobre o
   arquivo (medido: `EPERM`). A leitura passou a ter duas fases: bytes em memória (menos de 1 s com o handle
   aberto), depois o parse com o arquivo fechado. Ver ADR 0007.
2. **Mudança no meio do arquivo era reportada como `XML_MALFORMED`.** Depois de um erro de stream, o
   `stream.pipeline` fecha o `FileHandle` mesmo com `autoClose: false`. O `fstat` posterior recebia `EBADF`, e esse
   erro era engolido. Com as duas fases, a verificação acontece antes do parse, e essa classe de erro deixou de
   existir.
3. **O parse em memória bloqueava o event loop.** Um gerador síncrono de blocos impedia timers e I/O durante o
   parse inteiro, e o teste de heap só conseguia 1 amostra. Agora o parse cede ao event loop entre blocos
   (`setImmediate`). O teste exige mais de 3 amostras.
4. **A guarda de token podia ser contornada.** Na 1ª versão, um `>` legal dentro de atributo ou comentário zerava
   o contador, e havia custo quadrático com `<` sem `>`. Foi reescrita como máquina de estados de uma passada.
5. **Cross-check de estações falso no 1º save** (`stations_owned=0` com 1 estação lida). Investigado no próprio
   save, que mostrou um canteiro de obras (`state="construction"`). O snapshot passou a expor `state` e
   `underConstruction`, e o cross-check compara a stat só com as estações operacionais. Regra apoiada em 2
   observações.
6. **Primeiro saldo tratado como 0 (achado da revisão automática do Codex no PR #4).** O 1º lançamento retido de
   cada owner calculava o delta a partir de 0, o que contaria um saldo de abertura como receita. Além disso, a
   diferença era calculada contra o líquido total, como se todo trade estivesse vinculado. Agora esse delta é
   `null`, a validade do vínculo fica separada do crédito (`tradeLinks.unknownDelta`), e `creditDiffCents` compara
   o crédito com o bruto dos mesmos trades creditados (`creditedTrades`). Nos saves reais os 7 primeiros
   lançamentos partiam de 0, por isso o problema não aparecia.
7. **Teste de rename no Linux fixava qual verificação dispara.** O 1º CI do PR #4 falhou no ubuntu (Node 22 e 24):
   o rename sobre o arquivo aberto foi detectado pelo descritor (o inode substituído perde um link e muda o ctime),
   não pelo caminho. A detecção estava correta; o teste passou a aceitar qualquer das duas. O ramo POSIX não era
   exercitável localmente (Windows).

## 3. Saves reais (verificado; somente cópias)

As cópias foram feitas antes nesta mesma sessão, com o SHA-256 do original conferido antes e depois da cópia. Neste
ciclo, o leitor tocou **apenas as cópias**. O original só recebeu uma listagem de metadados (nome, tamanho, datas).

| cópia | SHA-256 (prefixo…sufixo) | igual ao registrado na cópia | hash antes = depois de cada leitura |
| --- | --- | --- | --- |
| 1º quicksave | `f738…8c6e` | sim | sim |
| 2º quicksave | `6fe0…2dd4` | sim | sim |

Resultados (números agregados; ids, nomes, GUID e saldos absolutos omitidos):

| | 1º save | 2º save |
| --- | --- | --- |
| tamanho / XML | 68.136.814 / 558.675.100 bytes | 65.810.942 / 546.423.601 bytes |
| CLI (`--trades --money-log`, padrões de concorrência) | exit 0, `attempts` 1 | exit 0, `attempts` 1 |
| tempo por leitura | 11,2–11,5 s | 11,4 s |
| heap retido (pico, GC forçado a cada 50 ms) | 1,5 MB | 1,7 MB |
| memória externa (buffer do arquivo) | 66,7 MB | 65,0 MB |
| RSS máximo do processo | 162–171 MB | 170–230 MB |
| naves / com vendas na janela | 12 / 8 | 14 / 8 |
| trades retidos / `trades_executed` | 675 / 711 | 718 / 762 |
| vínculos `tradeentry` válidos / com delta desconhecido (1º lançamento do owner) | 675 / 7 | 718 / 7 |
| trades creditados | 668 de 675 | 711 de 718 |
| ativos com receita conferida contra o log `money` | 8, todos dentro de 99¢ × trades creditados | 9 (inclui o buildstorage), todos dentro da tolerância |
| Σ `creditDiffCents` | 22.940 ¢ (cerca de 34 ¢ por trade: truncamento) | 24.096 ¢ |
| movimentações `money` / com delta desconhecido | 2.083 / 10 (= 10 owners) | 2.201 / 10 (= 10 owners) |
| 1º saldo + Σ deltas do jogador = último saldo | sim | sim |
| `unattributed` | 0 | 0 |
| estação | 1, em construção (2 módulos, plano com 1 entrada) | 1 operacional (9 módulos, 1 em construção; plano com 5 entradas; buildstorage vinculado) |
| **todos os cross-checks** | **`ok: true` (8/8)** | **`ok: true` (8/8)** |
| avisos | 0 | 0 |

Unidade do saldo: o último saldo do jogador no log `money` é igual a `player@money` × 100 nos 2 saves, e o do
buildstorage é igual a `account@amount` × 100. A cadeia de evidência está em `docs/save-schema-x4-9.00.md`. **Nada
foi convertido**: `unit: "unknown"`, `amountCents: null`.

## 4. Arquivos adversariais sintéticos (verificado)

| arquivo | resultado | tempo | heap retido (pico) | RSS |
| --- | --- | --- | --- | --- |
| gz de 1,1 MB com 1 atributo de 512 Mi caracteres e `>` a cada 1000 | `LIMIT_EXCEEDED` | 55 ms | 1,1 MB | 111 MB |
| mesmo formato com 64 Mi caracteres, limite padrão | `LIMIT_EXCEEDED` | — | 0,5 MB | — |
| mesmo formato com 64 Mi caracteres, `maxTokenChars` = 1 Gi (guarda inócua) | lido | — | **61,7 MB** | — |
| gz de 16 MB com 3 milhões de entradas `cargo`/`tradeoffer` e 1 trade | lido, economia correta | 8,8 s | 0,2 MB | 118 MB |

## 5. Comportamento do Windows com o save aberto (verificado, sondagem local)

Medido com um handle de leitura aberto pelo Node:

| operação de outro processo | resultado |
| --- | --- |
| gravar no lugar | permitido |
| apagar | permitido |
| renomear o próprio arquivo para outro nome | permitido |
| renomear e depois pôr um novo arquivo no lugar | permitido |
| substituir o arquivo por rename direto | `EPERM` |
| qualquer operação depois de fechar o handle | permitida |

O `CreationTime` do quicksave é de 2025, e o `LastWriteTime` foi regravado com o jogo aberto. Isso **não** distingue
entre gravação no lugar, `ReplaceFile` e *tunneling*: como o X4 grava continua desconhecido.

## 6. Não verificado / pendente

- **Leitura durante uma regravação real do X4: não verificado.** Os testes simulam todas as formas de gravação; o
  jogo não foi forçado a salvar no meio de uma leitura. Ler o save original com o jogo aberto contraria a regra de
  ler só cópias e exige autorização do PO. Proposta: incluir no protocolo do C02.
- **Risco residual no Windows:** um rename direto do jogo sobre o save, na janela de menos de 1 s da fase de
  leitura, falharia (ADR 0007).
- **Unidade do saldo: pendente de decisão da Aurora/PO** (R7). Aceitar a evidência interna ou exigir comparação com
  a UI.
- **Coleta de log do jogo:** fora do C01, proposta para o C02 (decisão da Aurora).
- `b`/`bmax` dos trades, `cargo`, `tradeoffer`, ware por módulo de produção, lucro: `unsupported`.

## 7. Instalação limpa e CI

Ver o PR do C01: resultado da instalação limpa local e dos 4 jobs do CI no commit submetido.

## 8. Homologação

A Aurora homologou o C01 no PR #4 (head `a55198b`, CI run 49017423656) **para uso offline sobre cópias estáveis**.
Leitura direta ou automática de saves ativos no Windows não é homologada. Os ajustes documentais exigidos (README,
ADR 0007 aceito com restrição, matriz, e por coerência a ajuda da CLI, ADR 0002 e o fallback do protocolo live)
estão no commit seguinte, sem mudança funcional. Os números de testes, mutações e cross-checks desta evidência foram
produzidos pelo executor; a homologação não os reexecutou.
