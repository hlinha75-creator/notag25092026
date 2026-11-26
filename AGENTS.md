# Manutenção do NOTAG

- Preserve alterações do usuário e confira se já existe uma tarefa sobre o mesmo problema.
- Registre a evidência e identifique o commit em execução antes de concluir um diagnóstico de regressão.
- Preserve interfaces existentes e acrescente teste para o comportamento afetado antes de extrair ou remover código.
- Trate SQLite, credenciais, backups e logs operacionais como dados restritos. Use fixtures e cópias isoladas nos testes.
- Alterações financeiras devem manter estado, saldo e histórico consistentes e suportar repetição segura. Mantenha as migrações aplicadas imutáveis.
- Documente falhas operacionais relevantes. Classifique erros esperados e evite suprimir os demais.
- Integre via pull request com CI verde. Produza pacotes a partir de um commit do GitHub e valide o manifesto.
- Deploy, restart e restauração de produção exigem autorização explícita. Em incidentes, preserve o estado antes de qualquer intervenção.
