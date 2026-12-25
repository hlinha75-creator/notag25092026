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
- Em alterações do Node, atualize juntos `.node-version` e o SHA-256 Linux x64 do release oficial no bootstrap. Valide a instalação estrita, o runtime e os módulos nativos em Linux antes de publicar.
- Inspecione a variante e o ID de destino do pacote. Publique o release a partir de um commit aprovado da `main`.
- Em incidentes, preserve o estado antes de intervir.

## Publicação e segurança operacional

- Lucas executa `!backup completo`, guarda os anexos e envia o ZIP de release à Discloud. O Codex prepara e valida o candidato, acompanha o CI e confere `/health` e a função alterada após o envio. Merge, deploy, restart, novos pagamentos e restauração de produção exigem autorização específica. Consulte o fluxo em `DEPLOY.md`.
- Mantenha somente `notag` rodando. Deixe `notag-hml-8d4a61` desligado entre ensaios. Teste em cópia local sintética por padrão. Use a homologação remota quando a validação depender da Discloud e use navegador ou Discord desktop quando precisar comprovar a interação real alterada.
- Preserve a persistência e a recuperação de eventos e sessões, a recuperação da revisão e dos relatórios, as transações financeiras, as contas vinculadas e a proteção contra pagamento duplicado. Após erro ou timeout de pagamento, confira o ledger antes de repetir.
- Preserve o snapshot antes de migrações pendentes, o CSV diário de saldos e os backups existentes. Confira espaço antes de publicar uma migração. O PR #14 e o arquivador automático permanecem pausados e dependem de autorização própria para serem retomados.

## Autonomia operacional com Lucas

- Ao receber autorização para uma tarefa ou lote, conduza até o resultado verificado. Faça as conferências, resolva falhas recuperáveis dentro do escopo e guarde os detalhes técnicos no registro protegido da execução. Envie um resumo curto ao concluir. Interrompa apenas quando uma decisão de Lucas for necessária e diga exatamente qual.
- Depois de aprovada e publicada, a política de retenção autoriza o arquivador a retirar, por ciclo, o mínimo de snapshots excedentes necessário para recuperar a reserva. Revalide elegibilidade, hashes e recuperação das cópias criptografadas no computador e no pendrive. Preserve os snapshots protegidos. Em falha de destino, preserve o original, sinalize cedo e tente no próximo ciclo.
- A autorização de pagamentos identifica os eventos. Conclua e concilie o lote sem nova confirmação entre eventos. Após erro ou timeout, leia o ledger antes de repetir. Novos pagamentos, merge, deploy e restauração de produção exigem autorização separada. O registro destas regras não amplia autorizações anteriores.
