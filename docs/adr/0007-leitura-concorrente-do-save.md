# ADR 0007 — Leitura concorrente segura do save

- **Status:** **aceito com restrição** (C01, issue #3; homologação da Aurora no PR #4) · **Data:** 2026-12-12

## Restrição de uso (homologação)

- Homologado **somente para uso offline sobre cópias estáveis**: cópia feita com o jogo fechado, ou save que o jogo
  não usa mais.
- **Não homologado** para leitura direta ou automática de saves ativos (quicksave, autosave) no Windows. O
  `EPERM` em rename sobre arquivo aberto pode interferir no salvamento do jogo, e reduzir a janela não elimina o
  risco. Este ADR não afirma que o jogo nunca espera pelo arquivo.
- Até o C02 validar uma estratégia que não bloqueie o jogo, em campanha descartável e com autorização expressa do
  PO, nenhuma leitura de saves ativos é automatizada.
- O desvio do R1 (abaixo) foi aceito exclusivamente para o escopo offline.

## Contexto

O caso de uso proposto era ler o quicksave/autosave enquanto o X4 está aberto (não homologado; ver a restrição acima). O jogo pode regravar o arquivo a qualquer
momento. Na máquina de teste, o quicksave foi regravado às 15:02 e às 16:02 com o jogo em execução.

Riscos:

- **Para o resultado:** misturar bytes de duas versões do arquivo e produzir um snapshot plausível, mas falso.
- **Para o jogo:** atrasar ou impedir o save.

Medido nesta máquina (Windows 11, NTFS, Node 24), com um handle de leitura aberto pelo Node:

| operação de outro processo | resultado |
| --- | --- |
| gravar no lugar (`writeFileSync`, `r+`) | permitido |
| apagar (`unlink`) | permitido |
| renomear o próprio save para outro nome (e depois pôr um novo no lugar) | permitido |
| **substituir por rename direto** (temp → nome do save, sobre o arquivo aberto) | **`EPERM`** |

Não foi possível determinar como o X4 grava. O `CreationTime` antigo do quicksave não distingue entre gravação no
lugar, `ReplaceFile` e o *tunneling* de nomes do NTFS.

Portanto, segurar o arquivo aberto durante todo o parse pode fazer um save do jogo falhar, se o jogo usar rename.
O parse leva cerca de 11 s em um save real de 558 MB descompactados.

## Decisão

1. **Duas fases.**
   - **Leitura:** os bytes compactados (cerca de 66 MB) são copiados para memória e o arquivo é fechado. O handle
     fica aberto menos de 1 s.
   - **Parse:** descompressão e SAX rodam sobre a cópia em memória. Durante o parse, o jogo pode gravar,
     substituir ou apagar o save sem efeito no resultado; o teste faz `rename` e `unlink` nessa fase.
2. **Prova de consistência dos bytes.** O arquivo é aberto só com a flag `r`, sem lock. A identidade é tomada como
   `stat` com `bigint` (tamanho, mtime e ctime em ns, id do arquivo, volume) em três pontos:
   - pelo caminho, antes de abrir;
   - pelo descritor, logo após abrir — tem de bater com o caminho;
   - depois do último byte, pelo descritor (tamanho, mtime, ctime) e pelo caminho (tamanho, mtime, id, volume).

   Também se exige que a leitura devolva exatamente `size` bytes e que não haja byte além do fim. Qualquer
   diferença gera `SAVE_CHANGED_DURING_READ`, e nenhum resultado parcial é emitido.
   A issue #3 pedia que "com o descritor aberto, outro processo consegue sobrescrever e renomear o arquivo". Isso
   vale para sobrescrever, apagar e renomear o próprio arquivo, mas **não** para substituí-lo por rename direto
   no Windows. Daí a decisão 1, que encurta a janela em vez de prometer o impossível.
3. **Arquivo recém-gravado.** Com `minStableMs`, um arquivo cujo mtime é mais novo que o limite é recusado com
   `SAVE_UNSTABLE`. É o padrão de 2000 ms na CLI; a biblioteca usa 0.
4. **Retentativa na CLI.** Só para os dois códigos acima: `--retries` (padrão 2, máximo 20) e `--retry-delay-ms`
   (padrão 1500). O resultado informa `attempts` e, em `retried`, cada tentativa descartada com o seu erro. A
   biblioteca nunca repete por conta própria.
5. **O leitor não cria cópia em disco nem pede lock.** Ele nunca cria arquivos. A cópia estável é feita fora do
   leitor, e é **obrigatória** para uso: as duas fases garantem a consistência do resultado, não a segurança do
   save do jogo.

## Consequências

- O RSS cresce com o tamanho do arquivo compactado: mais cerca de 66 MB em um save real. Por isso `maxFileBytes`
  caiu para 512 MiB por padrão.
- **Risco residual (Windows):** durante a fase de leitura, menos de 1 s, um *rename* do jogo sobre o save ainda
  recebe `EPERM`. Reduzir a janela não elimina o risco. Uma gravação no lugar não é afetada. Como o X4 grava não
  foi verificado; isso fica para o protocolo do C02. Por isso o uso fica restrito a cópias estáveis. Um teste documenta o comportamento por SO: no Windows `EPERM`, no POSIX a troca é detectada.
- **Limite da detecção:** uma regravação que preserve tamanho, mtime e ctime ao nanossegundo, sem trocar o id do
  arquivo, não seria detectada. Isso exige manipulação deliberada de timestamps; o jogo não tem motivo para isso.
  O sha256 dos bytes lidos é emitido na proveniência.
- A gravação no lugar no meio do arquivo agora é detectada **antes** do parse. Antes ela podia aparecer primeiro
  como `XML_MALFORMED`.

## Evidência

`packages/save-reader/test/concurrency.test.ts` cobre:

- append, truncamento, rename e gravação no meio do arquivo durante a leitura;
- `rename` e `unlink` durante o parse;
- um processo separado gravando e substituindo o save;
- alteração entre o `stat` e a abertura;
- `SAVE_UNSTABLE`.

`apps/collector/test/cli.test.ts` cobre a retentativa com sucesso, as tentativas esgotadas e os erros que não são
repetidos.

Mutações (desligar cada verificação, desligar a retentativa, ou fazer o parse com o arquivo aberto) fazem os testes
falharem. Ver `docs/evidence/c01-evidence.md`.
