# Changelog

## Candidato das Fases 0 e 1

- Preserva o conjunto de mudanças locais na branch de reconciliação.
- Recupera a republicação de missões removidas e a atualização condicional do ID da mensagem.
- Recupera a fila e a política de retentativas da produção para killfeed e relatórios de batalha.
- Identifica o commit, a versão e o manifesto do pacote no log de inicialização e em `/health`.
- Adiciona validação de configuração, cobertura, auditoria de dependências e publicação condicionada do artefato de CI.
- Atualiza `undici` no lockfile e declara Node 22 no pacote candidato da Discloud.
- Reconcilia a retenção de produção, recupera rotinas operacionais ativas e exige identidade válida na regra de proprietário.
- Exercita o rollback de SQLite com checksum e backup de emergência.
