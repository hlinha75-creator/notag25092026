# Arquitetura

`src/index.js` inicializa Discord, SQLite, rotinas e HTTP. Comandos e componentes em `src/commands` e `src/interactions` encaminham ações para serviços de domínio em `src/modules`. O servidor em `src/web` usa os mesmos domínios para as operações do portal. Repositórios e migrações usam SQLite em WAL.

O código de release em `src/runtime/buildInfo.js` lê o manifesto empacotado pelo CI. A configuração compartilhada em `src/config/validate.js` valida o ambiente de produção antes das migrações e da inicialização.

Consulte [a documentação de arquitetura existente](docs/ARQUITETURA.md) e [o diagnóstico inicial](AUDITORIA.md) para o inventário dos fluxos. A separação adicional dos domínios faz parte das fases posteriores.
