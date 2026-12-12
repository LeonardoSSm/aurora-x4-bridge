# ADR 0008 — Ingestão incremental de logs

- **Status:** proposto (C02.1, issue #5; aguarda homologação da Aurora) · **Data:** 2026-12-12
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
4. **Pelo menos uma vez, com confirmação do consumidor.**
   - O consumidor confirma um prefixo do lote.
   - O checkpoint é gravado depois desse prefixo, junto com o estado do consumidor, num único arquivo e de forma
     atômica (temporário, `fsync`, rename).
   - A idempotência física vem do `lineId`; a semântica vem do `eventId` do `trade-event/0.1`.
   - Exactly-once fica para o C03, quando efeitos e checkpoint puderem estar na mesma transação.
5. **Janelas completas.** Os trades vão ao ledger só como janela `window-begin`…`window-end` com contagem conferida.
   Isso preserva a semântica de `occurrence` do contrato. Uma janela aberta segura o checkpoint antes do início
   dela. Uma janela maior que um lote inteiro vai para a quarentena, para não travar a leitura.
6. **Campanha e sessão só de linha explícita.** Nada é inferido do nome do arquivo. Uma geração nova esquece o
   vínculo. Trades sem vínculo vão para a quarentena.
7. **Checkpoint local e fora do repositório.** A pasta de estado é recusada dentro de um repositório Git e quando se
   sobrepõe à pasta do log. O `checkpoint-store.ts` é o único módulo do pacote que escreve em disco, o que a guarda
   estática `no-write.test.ts` verifica.
8. **Só transporte sintético.** `game-log` é recusado com `TRANSPORT_NOT_HOMOLOGATED`; a CLI exige `--synthetic`.

## Consequências e limites (declarados, não escondidos)

- **Regravação indetectável:** truncado e regravado com bytes idênticos até o offset. O caso é testado, e a leitura
  continua.
- **Conteúdo trocado durante uma leitura:** só é percebido na leitura seguinte, se as âncoras mudarem. Uma
  diminuição de tamanho durante a leitura é detectada na hora (`changed-during-read`, nada é entregue).
- **Rotação sem o caminho do arquivo antigo:** vira lacuna `rotated-unread`. O que não foi lido se perde, mas
  aparece declarado.
- **Bloqueio no Windows, medido só em arquivo sintético** (`sharing.test.ts`). Com o descritor de leitura aberto,
  outro escritor:
  - **consegue:** acrescentar dados, truncar e renomear o arquivo para outro nome;
  - **não consegue:** substituí-lo por rename. Isso dá `EPERM` no Windows, como no ADR 0007.

  Se o jogo rotacionar o log dessa forma justamente durante uma leitura, a operação do jogo pode falhar. A janela
  é curta (uma leitura), mas **não** é zero. Como o X4 grava o log é desconhecido. Este ADR não afirma que o jogo
  nunca é atrapalhado; isso é medição do R9/R1, no C02.2.
- **Ledger em memória na CLI:** entre execuções, a deduplicação semântica é do consumidor (por `eventId`). Um
  armazenamento durável é do C03.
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
