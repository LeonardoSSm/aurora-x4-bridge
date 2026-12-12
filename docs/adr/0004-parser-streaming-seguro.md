# ADR 0004 — Parser streaming seguro e somente leitura

- **Status:** proposto (C00) · **Data:** 2026-12-12

## Contexto
Save real 9.00: 68 MB `.gz`, **558 MB** de XML, 1,8 milhão de entradas só no `economylog`. Carregar DOM é inviável;
o arquivo é entrada não confiável.

## Decisão
- `saxes@6.0.0` (SAX, ISC, sem dependências nativas): não processa DTD nem resolve entidades externas.
  Além disso o leitor **recusa qualquer `<!DOCTYPE>`** (`XML_DOCTYPE_FORBIDDEN`). Testes: XXE, billion laughs,
  entidade não declarada. Mutação comprovou defesa em profundidade: sem a recusa, o saxes ainda falha.
- `fs.open(path, 'r')` → hash/contagem → `gunzip` (detectado por magic bytes) → `StringDecoder` → SAX → extrator
  de estado. Coleções retidas: pilha de elementos, naves do jogador (limite), extensões de `info/patches` (limite,
  10 000) e apenas as 2 estatísticas usadas (`ships_owned`, `money_player`).
- **Limite conhecido (C01):** isso não é garantia absoluta de memória. O saxes acumula em memória o texto/atributo
  corrente, então um token gigante (atributo de centenas de MB) ainda é retido até o fim do token; falta limite de
  tamanho de token. Também falta detectar alteração concorrente do save durante a leitura (stat antes/depois,
  rejeição/retry). Ambos ficam registrados para o C01.
- Documento inteiro é lido até o fim para detectar truncamento (gz ou XML).
- Limites com erro explícito: arquivo (1 GiB), descompactado (4 GiB, anti-bomba), profundidade (512), naves
  (100 000), tempo (300 s). Configuráveis pela CLI.
- Caminho: explícito, `realpath`, extensões `.xml`/`.xml.gz` checadas no alvo real, raízes autorizadas opcionais.
- Nenhuma API de escrita no código de produção (regra ESLint + teste de guarda estática).

## Evidência
Save real: ~8 s, resultado idêntico em `.xml` e `.xml.gz`, concluiu com heap do V8 limitado a 48 MB; teste com
85 MB sintéticos mede heap retido < 16 MB (mutação que retém o documento sobe para 79 MB e falha).
