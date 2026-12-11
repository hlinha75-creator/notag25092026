# Manutenção do NOTAG

- Preserve alterações do usuário e confira se já existe uma tarefa sobre o mesmo problema.
- Registre a evidência e identifique o commit em execução antes de concluir um diagnóstico de regressão.
- Identifique a causa raiz. Siga o fluxo de ponta a ponta e procure implementações duplicadas, registros repetidos e efeitos concorrentes no bot, painel e scripts.
- Crie um teste de regressão com fixtures isoladas. Registre a falha na versão anterior e a aprovação na versão corrigida. Cubra reinicialização, falha parcial e repetição quando afetarem o comportamento.
- Execute a suíte completa, checagens estáticas e os testes de integração relevantes. Registre comando, ambiente e resultados no histórico de problemas e em `REGRESSION_TESTS.md`.
- Preserve interfaces existentes e acrescente teste para o comportamento afetado antes de extrair ou remover código.
- Trate SQLite, credenciais, backups e logs operacionais como dados restritos. Use fixtures e cópias isoladas nos testes.
- Alterações financeiras devem manter estado, saldo e histórico consistentes e suportar repetição segura. Mantenha as migrações aplicadas imutáveis.
- Documente falhas operacionais relevantes. Classifique erros esperados e evite suprimir os demais.
- Integre via pull request com todos os checks obrigatórios aprovados. Produza pacotes a partir de um commit do GitHub, valide o manifesto e confirme a versão efetiva do runtime e as integrações de deploy antes da publicação.
- Em alterações do Node, atualize juntos `.node-version` e o SHA-256 Linux x64 do release oficial no bootstrap. Valide o ZIP, a instalação estrita, o runtime ativo e os módulos nativos na homologação antes de solicitar deploy.
- Inspecione a variante do pacote e o identificador do aplicativo antes de enviar à Discloud. A homologação usa snapshot sintético, SQLite próprio e Discord simulado. A publicação do pacote de produção requer push na main e a autorização de deploy continua separada.
- Deploy, restart e restauração de produção exigem autorização explícita. Em incidentes, preserve o estado antes de qualquer intervenção.

## Autonomia operacional com Lucas

- Ao receber autorização para uma tarefa ou lote, conduza até o resultado verificado. Faça as conferências, resolva falhas recuperáveis dentro do escopo e guarde os detalhes técnicos no registro protegido da execução. Envie um resumo curto ao concluir. Interrompa apenas quando uma decisão de Lucas for necessária e diga exatamente qual.
- Depois de aprovada e publicada, a política de retenção autoriza o arquivador a retirar, por ciclo, o mínimo de snapshots excedentes necessário para recuperar a reserva. Revalide elegibilidade, hashes e recuperação das cópias criptografadas no computador e no pendrive. Preserve os snapshots protegidos. Em falha de destino, preserve o original, sinalize cedo e tente no próximo ciclo.
- A autorização de pagamentos identifica os eventos. Conclua e concilie o lote sem nova confirmação entre eventos. Após erro ou timeout, leia o ledger antes de repetir. Novos pagamentos, merge, deploy e restauração de produção exigem autorização separada. O registro destas regras não amplia autorizações anteriores.
