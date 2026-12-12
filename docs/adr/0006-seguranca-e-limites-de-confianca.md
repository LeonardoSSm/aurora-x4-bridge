# ADR 0006 — Segurança e limites de confiança

- **Status:** proposto (C00) · **Data:** 2026-12-12

## Decisão (restrições obrigatórias da issue, tornadas verificáveis)
1. **Somente leitura.** Não alterar dinheiro, inventário, reputação, naves ou saves; nenhuma ação de jogo.
2. **Sem execução arbitrária.** Nunca expor shell/exec, Lua arbitrário ou `RunScriptAction` genérico por MCP/API.
   Funções mutadoras da Extra UI API (`RunScriptAction`, `TeleportToAndTakeControlPosition`, `MoveNPC`,
   `SetTradeSalvage`, `PlaceConstructionMapFloating`, `DropConstructionMapFloating`,
   `SetConstructionMapFloatingPose`) ficam fora de qualquer adaptador. `GetMacroDataEx`/`GetConstructionMapSnap`
   (leitura) só no C05.
3. **Rede:** API futura em `127.0.0.1` por padrão; acesso remoto só com autenticação, autorização e consentimento
   explícito. Nenhuma telemetria enviada a terceiros por padrão.
4. **Campanha original:** qualquer teste com extensão só em cópia isolada, com backup verificado por hash e
   autorização do PO; comparar `modified` antes/depois. Não contornar mecanismos de proteção do jogo.
5. **Não afirmar** que live ou acesso direto por ChatGPT funciona antes de teste end-to-end.
6. **Licenças de terceiros** (Lua Log API e Extra UI API, aba "Permissions and credits", lida em 2026-12-12).
   Três situações distintas:
   - **Redistribuição** (reenviar/empacotar os arquivos deles): **proibida** "under any circumstances". Nada desses
     mods é versionado ou empacotado aqui; o usuário instala a partir das páginas oficiais.
   - **Modificação, uso de assets, forks e modificação via IA**: **somente com permissão** do autor. Não faremos.
   - **Uso como dependência externa** (mod próprio que chama as funções públicas declarando `<dependency>`): as
     permissões **não tratam** disso explicitamente. As próprias páginas documentam esse uso (seção "Usage", com
     exemplo de `content.xml`/`ui.xml`) e listam "Mods using this mod", o que indica intenção de servir de
     biblioteca — mas isso é leitura nossa, não permissão. **Pendência antes do C02:** confirmar por escrito com o
     autor (ChemODun) que um mod próprio, não comercial, pode depender das bibliotecas sem redistribuí-las.

## Verificação
ESLint (`no-restricted-imports`/`no-restricted-properties`), teste `no-write.test.ts`, teste de hash/mtime do save,
job de CI de arquivos sensíveis.
