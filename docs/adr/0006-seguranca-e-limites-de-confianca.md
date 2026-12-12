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
6. **Licenças de terceiros:** Lua Log API e Extra UI API proíbem redistribuição e modificação sem permissão do
   autor (inclusive via IA). Nada desses mods é versionado ou empacotado aqui; o usuário instala da fonte oficial.
   Depender deles por API em mod próprio deve ser confirmado com o autor antes do C02.

## Verificação
ESLint (`no-restricted-imports`/`no-restricted-properties`), teste `no-write.test.ts`, teste de hash/mtime do save,
job de CI de arquivos sensíveis.
