# Testes de regressão

| Comportamento | Evidência automatizada |
|---|---|
| Saque duplicado e saldo insuficiente | `test/notag.local.test.js` e `test/webDashboard.test.js` |
| Missão apagada no Discord e ID substituído | `test/missions.test.js` |
| Conteúdo aposentado e gatilho de voz duplicado | `test/retiredContent.test.js` e `test/temporaryVoice.test.js` |
| Cache e descritores do processo | `test/discordClientOptions.test.js` e `test/resourceMonitor.test.js` |
| HTTP 429, fila Albion e recuperação do ranking | `test/albionApi.test.js` e `test/notag.local.test.js` |
| Artefato alterado e Node incompatível | `test/releaseGuardrails.test.js` |
| Identidade de proprietário, retenção de produção, rollback e rotinas de startup | `test/reconciliation.test.js` |
| Voz de convidado, horário com segundos e Looter na composição CTA | `test/reconciliation.test.js` |
| OAuth da tesouraria, salvamento de configurações e migração de regras | `test/webDashboard.test.js`, `test/eventSavedConfigurations.test.js` e `test/mandatoryRulesMigration.test.js` |
| Startup, SIGTERM e persistência no Linux com Discord simulado | `test/linuxLifecycle.test.js` |

Execute `npm ci`, `npm test` e `npm run test:coverage` com Node 22. O CI também verifica sintaxe, arquivos rastreados e dependências. Testes usam bancos temporários.
