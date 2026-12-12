# ADR 0005 — Armazenamento local

- **Status:** proposto (C00) · **Data:** 2026-12-12

## Decisão
- C00 **não persiste nada**: a CLI só escreve JSON em stdout.
- C03 introduz SQLite local (arquivo na máquina do jogador, fora do repositório e fora da pasta do jogo).
  Eventos superseded ficam para auditoria; dados nunca saem da máquina por padrão.
- Nunca escrever em `Documents/Egosoft/X4/**` nem na instalação do jogo.
- Repositório é público: nada de saves, dumps, logs completos, caminhos pessoais ou credenciais. `.gitignore`
  bloqueia `*.gz`, `*.log`, `saves/`, `samples/`; job de CI `no-sensitive-files` falha se algo assim for versionado.
