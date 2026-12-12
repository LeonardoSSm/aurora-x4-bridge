# ADR 0008 — Ingestão incremental de logs

- **Status:** **aceito com restrição** (homologação da Aurora no PR #6; C02.1, issue #5) · **Data:** 2026-12-12
- **Vale para:** logs **sintéticos**, em ambiente local confiável, com **um escritor** e checkpoint íntegro. As
  restrições obrigatórias estão no fim deste ADR e no contrato (`docs/contracts/log-ingest.md`).
- **Escopo:** só logs sintéticos. Nada aqui foi medido contra o log real do X4.

## Contexto

O C02 quer telemetria a partir do log do jogo, escrito por um mod próprio via Lua Log API (R2). Esse caminho
depende de autorização do PO (C02.2). Por isso, o C02.1 constrói e testa a infraestrutura independente de mods:
leitura por offset, checkpoint, rotação, truncamento, deduplicação e isolamento de campanhas.

O que se sabe do log real vem só de pesquisa documental (matriz de viabilidade, linhas 8–10): a Lua Log API escreve
linhas `[UI     ] <tempo> [INFO   ] …` de até cerca de 8000 caracteres no log do jogo; o log só existe com uma opção
de linha de comando. Como, quando e se o jogo rotaciona ou trunca esse arquivo é desconhecido.

## Decisão

1. **Leitura por bytes, só linhas completas.** O offset é sempre o início de uma linha. A linha parcial fica para a
   próxima leitura. A linha acima do limite é pulada sem buffer e reportada uma vez, como `oversized`. A
   decodificação é UTF-8 estrita: bytes inválidos viram um registro `invalid-utf8`, não um caractere de
   substituição.
2. **Continuidade por identidade e conteúdo.**
   - A identidade (`dev`/`ino`/`birthtime`) diz se é o mesmo arquivo.
   - As âncoras (os 64 bytes antes do offset e a primeira linha) dizem se o conteúdo lido continua lá.
   - Tamanho menor que o offset é truncamento; âncora diferente é regravação.
   - Outro arquivo no caminho é rotação: o antigo é procurado só nos caminhos informados e drenado antes do novo.
   - Cada mudança abre uma geração nova e uma lacuna explícita, com limite inferior de bytes perdidos.
3. **O descritor fica aberto só durante uma leitura.** Ele é aberto com `'r'` e fechado no `finally`. Entre
   leituras, nada fica aberto.
4. **Pelo menos uma vez, com confirmação do consumidor e outbox durável até o ACK.**
   - O consumidor confirma um prefixo do lote.
   - O checkpoint é gravado depois desse prefixo, junto com o estado do consumidor, num único arquivo e de forma
     atômica (temporário, `fsync`, rename).
   - **Revisão do PR #6:** antes, a CLI gravava o checkpoint e só no fim escrevia o JSON no stdout. Um crash entre
     as duas coisas, ou uma falha numa passada seguinte, perdia eventos para sempre. Agora os efeitos assentados
     (trades, quarentena, lacunas, `session-reload`) viram entregas numeradas num **outbox que faz parte do estado
     do consumidor**. Elas são gravadas na mesma escrita do checkpoint e emitidas em toda execução até um ACK
     explícito (`--ack <seq>`). Escrever no stdout não é ACK. Com entregas demais pendentes, a leitura para
     (contrapressão).
   - A idempotência física vem do `lineId` e do `seq`; a semântica vem do `eventId` do `trade-event/0.1`.
   - Exactly-once fica para o C03, quando efeitos e checkpoint puderem estar na mesma transação do consumidor.
5. **Janelas completas e íntegras.** Os trades vão ao ledger só como janela `window-begin`…`window-end` com
   contagem conferida. Isso preserva a semântica de `occurrence` do contrato. **Revisão do PR #6:** qualquer linha
   ruim dentro da janela invalida a janela inteira (`window-corrupt`), mesmo que `count` bata com o resto. Linhas
   estrangeiras legítimas não invalidam. Uma janela aberta segura o checkpoint antes do início dela, e nada do trecho
   não assentado é publicado. Uma janela maior que um lote inteiro vai para a quarentena, para não travar a leitura.
6. **Campanha e sessão só de linha explícita, com linhagem persistida.** Nada é inferido do nome do arquivo. Uma
   geração nova esquece o vínculo, e trades sem vínculo vão para a quarentena. **Revisão do PR #6:** a linhagem
   (campanha de cada sessão, sessões substituídas por `loaded`) vai no checkpoint. Um processo novo continua
   recusando sessão antiga e sessão de outra campanha, porque a alternativa (um ledger novo por execução) aceitava
   as duas.
7. **Checkpoint local, fora do repositório, com escritor único.**
   - A pasta de estado é recusada dentro de um repositório Git, quando se sobrepõe à pasta do log e quando contém
     um caminho de rotação. **Revisão do PR #6:** a comparação também é feita no caminho físico (`realpath` do
     ancestral existente), por segmento e sem diferenciar maiúsculas no Windows. Antes, um symlink ou junction
     contornava a recusa, e um nome começando com `..` era tratado como "fora".
   - **Revisão do PR #6:** um lock `O_EXCL` garante um escritor por checkpoint; lock abandonado só é quebrado por
     decisão explícita. Independentemente do lock, `revision` e a comparação byte a byte antes do rename detectam
     um segundo escritor (`CHECKPOINT_CONFLICT`), em vez de sobrescrever em silêncio.
   - O `checkpoint-store.ts` é o único módulo do pacote que escreve em disco, o que a guarda estática
     `no-write.test.ts` verifica. A única remoção permitida é `unlink(this.lockFile)`.
8. **Transporte `game-log` recusado.** `game-log` é recusado com `TRANSPORT_NOT_HOMOLOGATED`, e a CLI exige
   `--synthetic`. **`--synthetic` é uma declaração do operador, não prova de origem:** o código não distingue um
   arquivo sintético de um log real no mesmo formato. Por isso o resultado é sempre marcado
   `evidence: "synthetic"`, e as regras operacionais (não apontar para logs reais) continuam valendo.
9. **Leitura verificada (revisão do PR #6).** Depois de ler, o trecho é lido de novo e o hash precisa ser igual; ao
   continuar de um checkpoint, as âncoras são reconferidas depois da leitura. Na dúvida, o resultado é descartado
   (`changed-during-read`) e a próxima leitura decide.

## Consequências e limites (declarados, não escondidos)

- **Regravação indetectável:** truncado e regravado com bytes idênticos até o offset. O caso é testado, e a leitura
  continua.
- **Conteúdo trocado durante uma leitura:** reescrita do mesmo tamanho e truncamento seguido de crescimento no
  trecho lido são detectados na hora, pela segunda leitura (`changed-during-read`, nada é entregue). Bytes antes do
  offset são reconferidos só nas âncoras. Uma troca que restaure os mesmos bytes antes da segunda leitura é
  invisível. Não há garantia de consistência absoluta; o custo é ler cada lote duas vezes.
- **Concorrência:** sem o lock, ainda há uma janela de corrida entre a última conferência e o rename. O lock é a
  garantia; a conferência é o detector. Lock de outro computador nunca é considerado abandonado.
- **Guardas de caminho:** conferidas na abertura. Um alias criado ou trocado depois disso (TOCTOU) não é detectado.
- **Outbox:** um checkpoint corrompido e descartado (`--reset-corrupt-checkpoint`) perde as entregas pendentes
  dele, e a lacuna `checkpoint-reset` diz isso. O outbox cresce até `maxPending` e então para a leitura.
- **Rotação sem o caminho do arquivo antigo:** vira lacuna `rotated-unread`. O que não foi lido se perde, mas
  aparece declarado.
- **Bloqueio no Windows, medido só em arquivo sintético** (`sharing.test.ts`). Com o descritor de leitura aberto,
  outro escritor:
  - **consegue:** acrescentar dados, truncar e renomear o arquivo para outro nome;
  - **não consegue:** substituí-lo por rename. Isso dá `EPERM` no Windows, como no ADR 0007.

  Se o jogo rotacionar o log dessa forma justamente durante uma leitura, a operação do jogo pode falhar. A janela
  é curta (uma leitura), mas **não** é zero. Como o X4 grava o log é desconhecido. Este ADR não afirma que o jogo
  nunca é atrapalhado; isso é medição do R9/R1, no C02.2.
- **Ledger em memória na CLI:** a linhagem é persistida, mas os eventos não. Entre execuções, a deduplicação
  semântica é do consumidor (por `eventId`), e desfazer eventos já exportados depois de um `loaded` também: a
  entrega `session-reload` é o evento de controle durável para isso. Um armazenamento durável é do C03.
- **Protocolo `AURORA-X4|v1`:** proposto e não verificado. A integração simulada não prova formato, disponibilidade
  nem segurança do log real.

## Alternativas rejeitadas

- **`fs.watch` como mecanismo principal:** pouco confiável no Windows (o X4 Log Watcher precisa de "forced refresh").
  O polling com contrapressão é o mecanismo; um watch pode no futuro só antecipar a leitura.
- **Inferir campanha pelo nome do arquivo ou pelo save mais recente:** proibido pela homologação.
- **Checkpoint e estado do consumidor em arquivos separados:** um crash entre as duas gravações deixaria posição e
  estado inconsistentes.
- **Descartar um checkpoint corrompido automaticamente:** esconderia a releitura. A decisão fica explícita e
  registrada como lacuna.
- **Tratar stdout como ACK (antes da revisão):** perde eventos num crash depois do commit. Rejeitado.
- **Protocolo de ACK com o checkpoint parado até o ACK (sem outbox):** exigiria reler e reprocessar o log para
  reentregar, o que muda o resultado quando o ledger da execução anterior não existe mais. O outbox guarda o que foi
  decidido.
- **Guardas só no caminho léxico (antes da revisão):** contornáveis por symlink ou junction.

## Restrições da homologação (obrigatórias)

Homologação da Aurora no PR #6 (head `c810bef`, CI 49041712964). Mudanças funcionais depois disso só com nova
revisão.

1. **ACK cumulativo.** O ACK só pode ser enviado depois que o consumidor persistiu todos os efeitos anteriores.
2. **Durabilidade.** A durabilidade demonstrada é contra falha de **processo**. Queda de energia não está coberta:
   o `fsync` do arquivo não equivale ao `fsync` do diretório em todos os sistemas operacionais.
3. **Reset reutiliza `seq`.**
   - O reset de checkpoint recomeça em `nextSeq = 1`. Um ACK antigo poderia eliminar entregas novas.
   - Não usar reset com consumidor ou ACKs anteriores.
   - Recuperação só em manutenção exclusiva, com novo identificador de fluxo ou checkpoint e reconciliação explícita.
   - **Pré-requisito do C03:** identidade de época/fluxo no ACK e nas entregas, com testes de ACK atrasado e de reset.
     Não deduplicar `seq` globalmente.
4. **Lock abandonado.**
   - Quebrar o lock é manutenção exclusiva. Duas recuperações concorrentes podem trocar o lock entre a leitura e o
     rename, então não há exclusão mútua nesse cenário.
   - Não usar `--break-stale-lock` com outra instância iniciando. Fortalecer antes de operação automatizada.
   - Sem lock, a comparação de digest é detecção best effort, não um CAS atômico.
5. **Limites.**
   - `maxPending` é limiar de contrapressão entre lotes, não teto rígido: o lote em processamento pode ultrapassá-lo.
   - Limitar bytes e linhagem antes de uso contínuo. Hoje a restauração recusa mais de 100 000 sessões, mas a
     gravação não limita: os dois lados precisam ficar compatíveis.
   - Guardas de caminho não são sandbox: usar diretórios confiáveis, sem aliases mutáveis.
6. **Fora da homologação.**
   - Continuam **não homologados**: rotação e logs reais, consistência absoluta, compatibilidade do protocolo,
     comportamento no Windows e `modified`. Nenhuma leitura de arquivo ativo e nenhum mod.
   - Deduplicação persistente, rollback de eventos já exportados e cobertura de janelas ficam para o C03, somente
     depois do C02.2 ou de uma decisão formal de replanejamento.
7. **C02.2** não começa sem autorização expressa do PO.
