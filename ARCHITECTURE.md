# Arquitetura

`src/index.js` inicializa Discord, SQLite, rotinas e HTTP. Comandos e componentes em `src/commands` e `src/interactions` encaminham ações para serviços de domínio em `src/modules`. O servidor em `src/web` usa os mesmos domínios para as operações do portal. Repositórios e migrações usam SQLite em WAL.

O código de release em `src/runtime/buildInfo.js` lê o manifesto empacotado pelo CI. A configuração compartilhada em `src/config/validate.js` valida o ambiente de produção antes das migrações e da inicialização.

O bootstrap entrega os eventos de negócio a `discordListeners.js` e o evento de mensagem a `messageDispatcher.js`. O scheduler coordena os jobs identificados dentro de cada processo. O monitor coleta RSS, CPU, atraso do event loop, contagens e tempos de jobs e tamanho das coleções temporárias.

O portal de saques usa as transações de `src/modules/finance/portalWithdraw.service.js` para gravar estado e auditoria. O adapter web publica a notificação no Discord após o commit. A localização de mensagens de evento fica em `eventPublication.js` e as respostas HTTP em `httpResponse.js`.

O executor de migrações permanece em `src/database/migrate.js`. Os arquivos em `src/database/migrations` conservam as definições históricas e a ordem de execução. O esquema atual termina na versão 93, que exige chave de idempotência nos novos lançamentos.

Consulte [a documentação de arquitetura existente](docs/ARQUITETURA.md) e [o diagnóstico inicial](AUDITORIA.md) para o inventário dos fluxos.
