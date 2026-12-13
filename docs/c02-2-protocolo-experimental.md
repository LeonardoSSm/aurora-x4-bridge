# Protocolo experimental do C02.2 — R1, R7 e R9

**Status: aprovado (opção 3); execução autorizada sob os gates técnicos deste documento.**

## Autorização

| Item | Registro |
| --- | --- |
| Autorização do PO | issue #5, comentário 7662366635 (2026-12-12). Ela cobre: instalação experimental das dependências, configuração do jogo, R1/R7/R9 e telemetria real em campanha descartável ou separada |
| Aprovação do protocolo | Aurora, PR #7 (head `73c479e`): **opção 3**, que inclui as fases 0 a 6 e o R1.6 (tail com o jogo aberto) |
| Forma | a autorização vale para todas as fases da opção 3, **condicionada aos gates técnicos**; não há nova autorização por fase. Um gate reprovado para o experimento |
| Fora da autorização | instalar mods no save principal; carregar a campanha principal com extensões ativas; modificar saves; redistribuir dependências sem licença; Volume Shadow Copy ou qualquer privilégio de administrador; contato externo não autorizado |
| Regra de interrupção | se não for possível garantir isolamento, ou se houver risco de perda de dados: interromper e registrar o bloqueio |
| Objetivo | demonstrar eventos reais do X4 chegando ao coletor **durante a execução do jogo**, com latência observada; verificar `modified` e a interferência na gravação |

Nenhum C03 nem uso na campanha principal antes da homologação do C02.2.

Até aqui:

- nada foi instalado e nenhuma extensão foi configurada;
- o jogo não foi iniciado com parâmetros;
- nenhum log real foi aberto e nenhum save ativo foi lido.

Se a autorização não vier, ou se a viabilidade falhar, o produto continua offline e o bloqueio é registrado em
`docs/evidence/c02-evidence.md`. Nenhum sucesso é simulado.

Este documento substitui, para o C02.2, a seção de passos de `docs/live-test-protocol.md` (C00), que continua como
histórico das perguntas originais e da tabela de decisão.

## O que mudou nesta revisão (e por quê)

| Ponto | Versão anterior | Problema | Agora |
| --- | --- | --- | --- |
| Leitura do log real (R1.2) | usar `aurora-x4-collector logs --synthetic` numa cópia do log real | contradiz a homologação do C02.1: `--synthetic` é declaração do operador, e logs reais não estão homologados | o coletor **não** é apontado para log real. A análise de formato usa só comandos de leitura do Windows numa cópia (seção 5, R1.2). Habilitar o transporte `game-log` exige mudança de código revisada pela Aurora (seção 7) |
| Tail com o jogo aberto | "rodar o tail" dentro do R1 | é leitura de arquivo ativo, proibida pelos ADR 0007 e 0008 até medição | virou o passo **R1.6**, depois da fase 4, condicionado a código revisado e com critérios de parada (seção 7) |
| Isolamento das extensões | "conta Windows separada" | a pasta `extensions\` da instalação do jogo é compartilhada por todas as contas: a conta separada isola saves e configuração, **não** os mods | escolha explícita de onde instalar e o que isso afeta (seção 3) |
| Sincronização em nuvem | só Steam Cloud | se a pasta Documentos estiver sincronizada por um serviço de nuvem, saves e configuração de teste se propagam do mesmo jeito | pausar e registrar **toda** sincronização (seção 3) |
| Campanha descartável | campanha nova **ou** cópia de save da principal | a cópia tem o mesmo identificador de campanha da principal; misturar as duas no ledger seria trivial | **campanha nova** em todas as fases (seção 3.2) |
| Ordem dos passos | T0–T6 seguidos | um único "sim" autorizava tudo, inclusive mods | fases com go/no-go técnico separado; restauração final obrigatória em qualquer desfecho (seção 6) |
| Rollback | T6 (restaurar e conferir) | sem gatilhos claros nem níveis | rollback em níveis, com gatilhos e ensaio obrigatório (seção 6) |

## 1. Dependências

### 1.1 Do jogo e do ambiente

| Item | Valor de referência | Conferência na data da execução |
| --- | --- | --- |
| X4: Foundations | 9.00 Steam, buildid 27093066 (matriz, linha 2) | registrar a versão e o build; **se mudaram, parar** e reavaliar as dependências |
| DLCs | só oficiais | listar |
| Steam | atualização automática do X4 **desativada** durante a sessão | registrar |
| Sincronização em nuvem | Steam Cloud do X4 e qualquer sincronização da pasta Documentos | pausadas e registradas (seção 3) |

### 1.2 De terceiros (pesquisa documental, sem contato com terceiros)

| Dependência | Versão vista | Fonte | Requisitos declarados pelo autor | Licença / permissões |
| --- | --- | --- | --- | --- |
| Lua Log API | 1.01 | Nexus Mods 2473; Workshop 3823580916 | Protected UI Mode **desativado**; testada pelo autor em 8.00 e 9.00 | proibido reenviar; modificar ou criar forks só com permissão do autor. Uso local, sem redistribuição |
| Extra UI API | 1.05 | Nexus Mods 2602; Workshop 3839783822 | Lua Log API ≥ 1.00; Protected UI Mode desativado; falha fechada em build desconhecido; verificado pelo autor em 9.00 Steam | idem |

Fonte e data da pesquisa: `docs/feasibility-matrix.md`, linhas 9 e 10 (2026-12-12).

**Gate de dependências (antes da fase 3):** reabrir as duas páginas oficiais na data da execução e registrar a
versão, a data, os requisitos, a licença e o SHA-256 do arquivo baixado. Baixar só das fontes oficiais. Antes de
instalar, inspecionar o conteúdo do arquivo (lista de arquivos; leitura do Lua e do XML) e registrar o que ele faz.
Nada é redistribuído e não há contato com o autor sem autorização. Pare se:

- a versão mudou e o autor não declara compatibilidade com o build da seção 1.1;
- aparecer uma dependência nova não listada aqui;
- houver qualquer indício de acesso à rede, execução externa ou escrita fora do log do jogo.

### 1.3 Próprias

| Item | Situação | Condição para uso no C02.2 |
| --- | --- | --- |
| `aurora-x4-collector snapshot` (C01) | homologado para **cópias estáveis** | medir `modified`, `extensions` e `extensionHistory` só em cópias feitas com o jogo fechado |
| `aurora-x4-collector logs` (C02.1) | homologado com restrições, **só logs sintéticos** | não é usado em log real nesta etapa (seção 7) |
| Mod de sonda próprio (R2) | **não existe** | escrever só depois de autorizado; código revisado pela Aurora **antes** de instalar; requisitos na seção 4 |
| Permissão do autor das APIs para um mod próprio dependente | **não determinada** | não bloqueia teste local sem redistribuição; bloqueia qualquer publicação. Contato com o autor só com autorização do PO |

## 2. Pré-condições (todas obrigatórias, conferidas antes de cada sessão)

- [ ] Autorização registrada (seção *Autorização*) e referenciada na evidência, sem dados pessoais.
- [ ] Isolamento escolhido e aplicado (seção 3).
- [ ] Backup feito e manifesto conferido (seção 4).
- [ ] Rollback **ensaiado** com sucesso (seção 6).
- [ ] Executor ciente da regra de parada (seção 8).
- [ ] **Nada pessoal na evidência:**
  - sem caminhos pessoais, IDs de Steam, identificadores de campanha reais, nomes de naves ou de estações;
  - usar rótulos (`camp-descartavel-1`) ou hashes truncados.

## 3. Isolamento da campanha

### 3.1 Onde testar (em ordem de preferência; inspecionar as condições antes de qualquer mudança)

| Opção | Isola saves e configuração | Isola mods | Observação |
| --- | --- | --- | --- |
| A. Máquina separada com o mesmo build | sim | sim | a mais segura |
| B. Mesma máquina, conta Windows separada | sim | **só se os mods ficarem na pasta de extensões do usuário de teste** | se a instalação for na pasta do jogo, os mods ficam ativos para todas as contas, inclusive a da campanha principal |
| C. Mesma conta | não | não | **não aprovada** (Aurora, PR #7): exigiria mover os saves principais e alterar a sincronização da conta principal |

Regras da aprovação:

- Preferir A, se houver máquina separada com build compatível.
- Senão, B, com isolamento **efetivo** de saves, configuração e extensões.
- Não presumir disponibilidade nem permissão administrativa.
- Não mover saves principais nem alterar as sincronizações da conta principal sem confirmação específica. Escolher
  o ambiente que dispense essas alterações, ou pedir só a decisão indispensável.

Onde o X4 procura extensões (pasta do jogo e/ou pasta do usuário) **não** foi verificado neste projeto. A fase 0
inspeciona; o primeiro passo da fase 3 confirma e registra qual pasta foi usada. A escolha que não afeta outras
contas tem preferência.

### 3.2 Campanha de teste

- **Todas as fases** usam uma campanha **nova**, iniciada para o teste, com rótulo `camp-descartavel-N`. Ela nunca é
  carregada fora do teste. Isso segue a aprovação da Aurora no PR #7.
- Limitação declarada: o save de uma campanha nova é bem menor que o da campanha principal, então as durações do R9
  medem um caso mais leve que o real. Usar uma cópia de save da principal exigiria confirmação específica. Ela não
  está incluída.
- Autosave desligado durante os passos que comparam saves. Salvar só em slots novos, nunca sobre um existente.

### 3.3 Proteção da campanha principal

- Os saves da campanha principal **não são movidos** (opção C não aprovada).
- Em qualquer opção, a campanha principal **não é carregada** enquanto houver extensão instalada ou Protected UI
  desativado.
- A campanha principal **não é jogada** entre o backup e o fim do rollback. O nível 2 do rollback restaura a pasta de
  usuário inteira e descartaria qualquer progresso feito nesse intervalo.
- Sincronização: no ambiente de teste (máquina ou conta separada), desligar o Steam Cloud do X4 e a sincronização
  da pasta Documentos antes de abrir o jogo, e registrar como "pausado/retomado", sem caminhos. As sincronizações
  da conta principal **não** são alteradas sem confirmação específica.

## 4. Backup e mod de sonda

### 4.1 Backup

O que entra:

1. a pasta de usuário do X4 inteira: saves, configuração, configuração de conteúdo e de extensões, e a pasta de
   extensões do usuário, se existir;
2. a listagem com SHA-256 da pasta `extensions\` da instalação do jogo (normalmente vazia neste ambiente) e das
   opções de inicialização do X4 na Steam (anotadas);
3. o estado do Protected UI Mode (anotado).

Como:

- um zip numa unidade local **não sincronizada**, fora do repositório;
- um manifesto SHA-256 de cada arquivo (`Get-FileHash -Algorithm SHA256`), gravado junto do zip e numa segunda
  mídia;
- conferência: extrair o zip numa pasta temporária e comparar com o manifesto. Ele só vale com 100% de igualdade;
- retenção: até o PO encerrar o C02.2.

O manifesto tem caminhos pessoais. **Não vai para o repositório**: a evidência registra só a contagem de arquivos e o
hash do manifesto.

### 4.2 Requisitos do mod de sonda (R2)

- Somente leitura. Chama **apenas** `ExtraUI.Available()` e `ExtraUI.GetEconomyTradeLog`, e escreve só pela Lua Log
  API (linhas `AURORA-X4|v1`, contrato em `docs/contracts/log-ingest.md`).
- Proibido:
  - ações de jogo, `RunScriptAction` genérico, Lua arbitrário, escrita em arquivo e rede;
  - alterar dinheiro, inventário, reputação, naves ou saves.
- O código é revisado pela Aurora antes da instalação. Ele não vai para o Workshop nem para o Nexus, e não é
  redistribuído.

## 5. Fases e passos

Cada fase termina num **go/no-go** técnico. Uma fase reprovada encerra o C02.2 no ponto em que
está, com rollback (seção 6).

### Fase 0 — preparação (sem abrir o jogo)

1. Conferir a autorização, a versão do jogo e as dependências (seção 1).
2. Isolamento (seção 3), backup (seção 4) e **ensaio do rollback** (seção 6).
3. Medir a linha de base da campanha de teste com o `snapshot` numa cópia (T0).

### Fase 1 — vanilla, sem mod

| Passo | Ação | Registrar |
| --- | --- | --- |
| **R9** | **linha de base:** 20 quicksaves **sem** leitor. **Com leitor:** 20 quicksaves com uma cópia periódica em laço feita por comando do Windows, sem o coletor (estratégia A da seção 5.1) | duração de cada gravação nos dois cenários (amostra completa, não só a média); falhas ou esperas de gravação do jogo; cópias descartadas por instabilidade |
| **T1 / R1.1** | iniciar com `-logfile <nome>` | onde o arquivo é criado; encoding (BOM?); terminador (LF/CRLF); se é truncado ou rotacionado ao iniciar, ao carregar um save e ao sair; o tamanho a cada 10 s (só tamanho e data, **sem abrir o arquivo** com o jogo aberto) |
| **R1.2** | com o jogo **fechado**: copiar o log e inspecionar a cópia só com leitura (`Get-Item`, `Format-Hex` dos primeiros bytes, contagem de linhas) | encoding, terminadores, comprimento máximo de linha; trechos só anonimizados e curtos |
| **T1-modified** | salvar em slot novo, fechar, medir a cópia | `modified`, `extensions`, `extensionHistory` |

Go/no-go: `modified` registrado; nenhuma falha de gravação do jogo atribuível à cópia; hashes da campanha principal
iguais ao manifesto.

#### 5.1 Estratégias do R9 (medir, nunca presumir)

| Estratégia | Como medir |
| --- | --- |
| A. esperar estabilidade (tamanho e data parados por N s), copiar e conferir a identidade antes e depois | 20 quicksaves seguidos com a cópia em laço; contar falhas de save do jogo (mensagem na tela ou no log) e cópias descartadas |
| B. fim de gravação sinalizado no log (se o R1 mostrar uma linha confiável) | idem, disparando a cópia pela linha do log. Exige o R1.6 autorizado |
| C. Volume Shadow Copy | **fora da autorização** (exige privilégio de administrador). Se A e B falharem, registrar o bloqueio |

Critério: **zero** falhas ou esperas do jogo em 20 gravações e duração das gravações com leitor compatível com a
linha de base, com a amostra registrada. Sem isso, o ADR 0007 continua restrito a cópias estáveis. Mesmo com o
critério atendido, **20 sucessos não provam risco zero**: o resultado vira evidência, não homologação.

As cópias de arquivo ativo do R9 são uma **exceção experimental restrita à campanha descartável**. Não são uso
homologado. Volume Shadow Copy e qualquer privilégio de administrador estão **fora** da autorização.

### Fase 2 — Protected UI Mode desativado, sem mod (T2)

Desativar, jogar 5 min, salvar em slot novo, fechar e medir a cópia. Go/no-go: `modified` registrado.

### Fase 3 — Lua Log API (T3, R1.3)

Instalar à mão (nunca por inscrição no Workshop, que atualiza sozinha) a versão registrada. Registrar a pasta usada.
Medir:

- se a linha de teste `[UI     ] t [INFO   ] …` aparece (na cópia do log, com o jogo fechado);
- o tamanho máximo real de linha;
- `modified`.

### Fase 4 — Extra UI API e mod de sonda (T4, R1.4, R1.5)

Medir:

- `ExtraUI.Available()`, inclusive o 10º flag (trade log);
- o formato real das linhas `AURORA-X4|v1`;
- se os ids batem com o `[0x…]` do save;
- `modified`.

A latência só pode ser medida com o R1.6.

### R1.6 — tail com o jogo aberto (entre a fase 4 e a fase 5)

Executado **depois da fase 4 e antes da remoção** das fases 5 e 6, com as extensões ainda instaladas. Alternativa:
uma nova sessão isolada, com reinstalação controlada. Pré-requisitos e critérios na seção 7.

### Fase 5 — remoção (T5)

Remover as extensões, reativar o Protected UI Mode, carregar o save de T4, salvar em slot novo e medir. Isso mede se
`modified` e `extensionHistory` **persistem**. Uma extensão removível não significa que `modified=0` foi preservado.

### Fase 6 — restauração (T6)

Rollback completo (seção 6, níveis 1 a 4) e conferência do manifesto. **Obrigatória em qualquer desfecho:**
- experimento concluído;
- interrompido por gate;
- encerrado depois de qualquer fase.

O ambiente volta ao estado original: opções de inicialização, Protected UI Mode, extensões, atualização automática e
sincronizações do ambiente de teste.

## 6. Rollback

### Níveis

| Nível | Ação | Quando |
| --- | --- | --- |
| 1 | fechar o jogo; remover as extensões instaladas; reativar o Protected UI Mode; retirar `-logfile` das opções de inicialização | fim das fases 2 a 5, ou qualquer gatilho |
| 2 | restaurar a pasta de usuário do X4 a partir do zip e conferir o manifesto (100%) | fase 6, ou qualquer gatilho |
| 3 | conferir os hashes da campanha principal contra o manifesto (a opção C, que os moveria, não foi aprovada) | fase 6 |
| 4 | se algo foi posto na pasta do jogo: "verificar integridade dos arquivos" pela Steam e conferir a listagem da seção 4.1; religar a atualização automática e as sincronizações | fase 6 |

### Gatilhos (qualquer um → parar e executar os níveis 1 a 4)

- qualquer arquivo da campanha principal com hash diferente do manifesto;
- a campanha principal carregada por engano com extensão instalada ou Protected UI desativado;
- falha, erro ou espera de gravação de save ou de log reportada pelo jogo;
- crash do jogo;
- arquivo inesperado criado fora da pasta de usuário do X4;
- versão do jogo ou de dependência diferente da registrada;
- qualquer sinal de rede ou de escrita feita por um mod.

### Ensaio obrigatório (fase 0)

Executar os níveis 2 e 3 numa pasta temporária, a partir do backup recém-feito, e conferir o manifesto. Sem ensaio
bem-sucedido, nenhuma fase começa.

## 7. O coletor no C02.2

- **Não** apontar `aurora-x4-collector logs` para log real com `--synthetic`. Isso falsearia a declaração que a
  homologação do C02.1 exige.
- **R1.6 — tail com o jogo aberto.** É a primeira leitura de arquivo ativo do projeto. Está coberto pela opção 3,
  e só acontece depois de:
  1. as fases 1 a 4 concluídas e o formato real do log conhecido;
  2. um **PR** com o transporte experimental e o mod de sonda, revisado pela Aurora. A sonda é revisada **antes de
     ser instalada**; o transporte, antes da leitura ao vivo. A mudança precisa:
     - preservar `evidence` distinto de `synthetic`;
     - usar uma identidade de época/fluxo no ACK e nas entregas (pré-requisito da homologação do C02.1);
     - ter limites de bytes e de linhagem;
     - fazer a recuperação de lock de forma exclusiva, conforme a homologação;
  3. critério de parada: qualquer erro de escrita do jogo no log, o log parar de crescer, ou `EPERM` observado.
     Lembre que o ADR 0008 mediu, em arquivo sintético, que substituir o arquivo por rename falha no Windows enquanto
     uma leitura está em curso.

## 8. Critérios de segurança (resumo)

1. Nenhuma ação fora da autorização registrada; todo gate técnico reprovado interrompe o experimento.
2. A campanha principal nunca é carregada com mod instalado ou Protected UI desativado, nunca recebe save de teste e
   não é jogada entre o backup e o fim do rollback.
3. Nada é baixado fora das páginas oficiais; tudo é instalado à mão; versões e SHA-256 registrados.
4. Nenhum mod com rede, ação de jogo, escrita, `RunScriptAction` genérico ou Lua arbitrário. O mod de sonda é
   revisado pela Aurora antes.
5. Nenhum arquivo ativo é lido pelo projeto: saves só em cópias estáveis; log só depois de fechar o jogo, salvo o
   R1.6 autorizado.
6. Rollback ensaiado antes; gatilhos da seção 6 interrompem tudo.
7. Nada pessoal, nenhum save, log completo, dump ou manifesto no repositório. O job `no-sensitive-files` da CI recusa
   `.log`, `.sav`, `.gz` e `.dmp`.
8. Nenhum sucesso simulado: cada passo é **verificado**, **não verificado** ou **bloqueado**, com evidência.

## 9. Opções apresentadas ao PO (decisão: opção 3, aprovada pela Aurora no PR #7)

| Opção | Escopo | Risco para a campanha principal | O que responde |
| --- | --- | --- | --- |
| **1 (recomendada para começar)** | fases 0 e 1 (vanilla: R9, `-logfile`, formato do log numa cópia) | mínimo: nenhum mod, nenhuma configuração de UI alterada | R9 (cópia sem bloquear o jogo); se `-logfile` mexe em `modified`; formato real do log |
| 2 | opção 1 + fases 2 a 6 (mods), em campanha nova | depende do isolamento escolhido (seção 3.1) | R7 completo; viabilidade do canal live (R1.3–R1.5) |
| 3 | opção 2 + R1.6 (tail com o jogo aberto) | leitura de arquivo ativo | latência e segurança do tail; exige mudança de código revisada antes |
| 4 | não autorizar | nenhum | o produto segue offline (C01) |

Todas as opções terminam na fase 6 (restauração), inclusive a opção 1 quando concluída ou interrompida.

## 10. Evidência esperada

Para cada passo, registrar:

- data e hora;
- versão do jogo e build;
- versões e SHA-256 dos mods;
- o comando executado;
- o resultado, anonimizado;
- se o passo ficou verificado, não verificado ou bloqueado;
- compatibilidade e `modified` **por fase**.

Exemplos reais de linhas de log só entram no repositório anonimizados, com no máximo poucas linhas e nunca o arquivo
completo.
