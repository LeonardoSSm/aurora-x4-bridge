# ADR 0004 — Parser streaming seguro e somente leitura

- **Status:** aceito (C00, homologado); atualizado no C01 · **Data:** 2026-12-12

## Contexto
Save real 9.00: 68 MB `.gz`, **558 MB** de XML, 1,8 milhão de entradas só no `economylog`. Carregar DOM é inviável;
o arquivo é entrada não confiável.

## Decisão
- `saxes@6.0.0` (SAX, ISC, sem dependências nativas): não processa DTD nem resolve entidades externas.
  Além disso o leitor **recusa qualquer `<!DOCTYPE>`** (`XML_DOCTYPE_FORBIDDEN`). Testes: XXE, billion laughs,
  entidade não declarada. Mutação comprovou defesa em profundidade: sem a recusa, o saxes ainda falha.
- `fs.open(path, 'r')` → bytes em memória (C01) → hash → `gunzip` (detectado por magic bytes) → `StringDecoder` → SAX → extrator
  de estado. Coleções retidas: pilha de elementos, naves do jogador (limite), extensões de `info/patches` (limite,
  10 000) e apenas as 2 estatísticas usadas (`ships_owned`, `money_player`).
- **Limite de token (C01):** o saxes acumula em memória o token corrente (tag com atributos, texto, comentário,
  CDATA, PI). O `TokenGuard` percorre o texto decodificado **antes** do parser e recusa qualquer token acima de
  `maxTokenChars` (padrão 1 Mi caracteres; o maior token real tem cerca de 1,4 k) com `LIMIT_EXCEEDED`. Os tokens
  são delimitados como no XML: um `>` dentro de aspas, comentário, CDATA ou subconjunto interno não encerra o
  token. Faz uma passada linear, com estado mantido entre blocos. Mutações comprovam cada um desses casos.
- **Coleções do C01**, cada uma com limite explícito:
  - ativos do jogador (1 000 000);
  - estações (10 000);
  - grupos de módulos por estação (10 000);
  - trades retidos (200 000);
  - lançamentos `money` (1 000 000).

  `cargo` e `tradeoffer` (cerca de 1,7 milhão de entradas) são descartados ao passar: um teste confirma que 1
  milhão de entradas retém menos de 4 MB.
- **Leitura concorrente (C01):** ver ADR 0007. O parse passou a rodar sobre uma cópia em memória dos bytes
  compactados, e o arquivo fica fechado durante o parse. Com isso, o limite padrão de arquivo caiu de 1 GiB para
  512 MiB, porque ele também limita esse buffer.
- Documento inteiro é lido até o fim para detectar truncamento (gz ou XML).
- Limites com erro explícito: arquivo (512 MiB desde o C01), descompactado (4 GiB, anti-bomba), profundidade (512), naves
  (100 000), tempo (300 s). Configuráveis pela CLI.
- Caminho: explícito, `realpath`, extensões `.xml`/`.xml.gz` checadas no alvo real, raízes autorizadas opcionais.
- Nenhuma API de escrita no código de produção (regra ESLint + teste de guarda estática).

## Evidência
C01, nos dois saves reais (cópias):
- 11,2–11,5 s por leitura;
- heap retido de pico de 1,5–1,7 MB;
- cerca de 66 MB de memória externa (o buffer do arquivo);
- RSS máximo de 171–230 MB;
- hash da cópia idêntico antes e depois.

Arquivos adversariais sintéticos:
- token único de 512 Mi caracteres, com `>` a cada 1000, em um gz de 1,1 MB: recusado com `LIMIT_EXCEEDED` em
  55 ms, com heap retido de 1,1 MB;
- o mesmo formato com 64 Mi caracteres e o limite desligado (`maxTokenChars` = 1 Gi) retém 61,7 MB, contra
  0,5 MB com o limite;
- 3 milhões de entradas `cargo`/`tradeoffer`: heap retido de 0,2 MB.

Detalhes em `docs/evidence/c01-evidence.md`. Os testes de 85 MB sintéticos continuam medindo heap retido abaixo de
16 MB e agora também provam que o parse não bloqueia o event loop: o amostrador a cada 25 ms precisa rodar.

C00: save real ~8 s, resultado idêntico em `.xml` e `.xml.gz`, concluiu com heap do V8 limitado a 48 MB; teste com
85 MB sintéticos mede heap retido < 16 MB (mutação que retém o documento sobe para 79 MB e falha).
