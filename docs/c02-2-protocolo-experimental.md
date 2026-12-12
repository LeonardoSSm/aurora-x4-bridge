# Protocolo experimental do C02.2 — R1, R7 e R9

**Status: preparado, não executado. Bloqueado até a autorização expressa e por escrito do PO.**

O C02.1 entrega este protocolo e nenhuma execução:

- nada foi instalado e nenhuma extensão foi configurada;
- o jogo não foi iniciado com parâmetros;
- nenhum log real foi aberto e nenhum save ativo foi lido.

Se a autorização não vier, ou se a viabilidade falhar, o produto continua offline e o bloqueio é registrado em
`docs/evidence/c02-evidence.md`. Nenhum sucesso é simulado.

Este documento substitui, para o C02.2, a seção de passos de `docs/live-test-protocol.md` (C00), que continua como
histórico das perguntas originais.

## 0. Pré-condições (todas obrigatórias, conferidas antes de cada sessão)

- [ ] **Autorização escrita do PO** registrada na issue #5. Ela precisa citar:
  - a máquina e a data;
  - cada passo autorizado (R1, R7 e R9 separadamente);
  - os mods e as versões;
  - se é permitido iniciar o jogo com `-logfile`.
- [ ] **Campanha descartável:** campanha nova, ou cópia de um save gravada num slot novo (`save_9xx`). Ela nunca é
      carregada de volta na campanha principal. Autosave desligado durante os passos.
- [ ] **Isolamento:**
  - de preferência, conta Windows ou máquina separada com a mesma build;
  - se for a mesma conta, Steam Cloud desligado para o X4 durante todo o teste.
- [ ] **Backup integral** da pasta de saves e da configuração do X4:
  - zip fora de pastas sincronizadas (OneDrive e similares);
  - manifesto SHA-256 de cada arquivo (`Get-FileHash`), conferido antes de começar.
- [ ] **Rollback ensaiado:** restaurar o backup numa pasta de teste e conferir o manifesto, antes do primeiro passo.
- [ ] **Mods instalados à mão** na pasta `extensions\`, nunca por inscrição no Workshop, que atualiza sozinha.
  - Registrar a versão e o SHA-256 do arquivo baixado da página oficial.
  - Nada disso é copiado para o repositório.
- [ ] **Medição de `modified`:** `aurora-x4-collector snapshot --save <cópia> --allow-root <pasta de cópias>`. Ela
      lê sempre uma **cópia** feita com o jogo fechado (ADR 0007).
- [ ] **Nada pessoal na evidência:** sem caminhos pessoais, IDs de Steam, GUIDs de campanha reais ou nomes de
      naves e estações. Use hashes ou rótulos (`camp-descartavel-1`).

Regra de parada: se qualquer arquivo da campanha principal mudar de hash, pare, restaure o backup (passo T6) e
registre.

## 1. R1 — viabilidade local

| Passo | Ação (só com autorização) | Registrar |
| --- | --- | --- |
| R1.1 | iniciar o X4 com `-logfile <nome>` na campanha descartável | caminho do arquivo; encoding (BOM?); terminador (LF/CRLF); quando é criado; se é truncado ou rotacionado ao iniciar, ao carregar um save e ao sair; cadência de *flush* (tamanho a cada 10 s durante o jogo) |
| R1.2 | ler o log **depois de fechar o jogo**, numa cópia, com `aurora-x4-collector logs --synthetic …` | o comando exige `--synthetic` porque o transporte real não está homologado; aqui ele só serve para contar linhas, lacunas e quarentena da cópia; o resultado não vira evidência de formato |
| R1.3 | instalar a Lua Log API (versão registrada) e desativar o Protected UI Mode | se as linhas `[UI     ] t [INFO   ] …` aparecem; tamanho máximo real de linha |
| R1.4 | instalar a Extra UI API (versão registrada) | `ExtraUI.Available()`, incluindo o 10º flag (trade log) nesta build |
| R1.5 | mod próprio mínimo (R2), só leitura, escrevendo `AURORA-X4\|v1` | formato real das linhas; latência de `GetEconomyTradeLog`; ids batem com o `[0x…]` do save? |

Medição de concorrência no log (parte do R1 e do R9): com o jogo aberto, rodar o tail **somente depois de
autorizado** e observar se o jogo registra erro de escrita no log, ou se o arquivo deixa de crescer. O ADR 0008
mediu em arquivo sintético que substituir o arquivo por rename falha no Windows enquanto uma leitura está em curso.
Esse é o caso a vigiar.

### Dependências externas (pesquisa documental, sem contato com terceiros)

| Dependência | Versão vista | Fonte | Licença / permissões | Situação |
| --- | --- | --- | --- | --- |
| Lua Log API | 1.01 | Nexus Mods 2473; Workshop 3823580916 | aba "Permissions and credits" do Nexus: proibido reenviar a outros sites; modificar ou criar forks só com permissão do autor | uso como dependência **instalada pelo usuário**; nada redistribuído |
| Extra UI API | 1.05 | Nexus Mods 2602; Workshop 3839783822 | mesmas restrições | idem |
| Termos do Workshop para mods de terceiros | — | — | **não determinada** (não pesquisada a fundo; não é necessária se a instalação for manual) | — |
| Permissão do autor para um mod próprio que dependa das duas APIs | — | — | **não determinada**: exige contato com o autor, que só o PO pode autorizar | bloqueia a publicação de qualquer mod próprio; não bloqueia o teste local |

Fonte e data da pesquisa: `docs/feasibility-matrix.md`, linhas 9 e 10 (2026-12-12). Ela será revista na data da
execução.

## 2. R7 — indicador `modified`

Passos T0–T6 de `docs/live-test-protocol.md`, na campanha descartável. Cada passo:

1. carregar o save do passo anterior;
2. jogar 5 min de jogo;
3. salvar num slot novo e fechar o jogo;
4. copiar o save e medir a cópia (`modified`, `extensions`, `extensionHistory`).

| Passo | Mudança |
| --- | --- |
| T0 | nenhuma (controle vanilla) |
| T1 | `-logfile` |
| T2 | Protected UI Mode desativado, sem mods |
| T3 | + Lua Log API |
| T4 | + Extra UI API + mod próprio |
| T5 | remover as extensões, reativar o Protected UI Mode, carregar o save de T4 e salvar |
| T6 | restaurar o backup e conferir o manifesto SHA-256 |

O resultado alimenta a tabela de decisão do `live-test-protocol.md`. A decisão sobre a campanha principal é do PO.
Uma extensão removível **não** significa que `modified=0` foi preservado: T5 existe para medir exatamente isso.

## 3. R9 — leitura concorrente do save sem bloquear o jogo

Hipóteses a medir, nunca a presumir:

| Estratégia | Como medir |
| --- | --- |
| A. esperar estabilidade (tamanho e mtime parados por N s), copiar e conferir a identidade antes e depois | gravar 20 saves seguidos (quicksave), com a cópia rodando em laço; contar falhas de save do jogo (mensagem na tela ou no log) e cópias descartadas |
| B. fim de gravação sinalizado no log (se o R1 mostrar alguma linha confiável) | idem, disparando a cópia pela linha do log |
| C. Volume Shadow Copy | só se A e B falharem; exige privilégio de administrador, que precisa de autorização separada |

Critério: **zero** falhas ou esperas do jogo em 20 gravações, com evidência. Sem isso, o ADR 0007 continua restrito
a cópias estáveis.

## 4. Evidência esperada

Para cada passo, registrar:

- data e hora;
- versão do jogo e build;
- versões e SHA-256 dos mods;
- o comando executado;
- o resultado, anonimizado;
- se o passo foi verificado, ficou não verificado ou ficou bloqueado.

Exemplos reais de linhas de log só entram no repositório anonimizados, com no máximo poucas linhas e nunca o arquivo
completo. O job `no-sensitive-files` da CI recusa arquivos `.log`.
