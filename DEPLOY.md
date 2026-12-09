# Build, deploy e recuperação

O GitHub é a fonte de código para futuras releases. Os PRs passam pelo CI, que empacota, extrai e verifica as duas variantes. O CI publica a variante de release apenas após push aprovado na `main`. O push da branch candidata publica somente a variante sintética de homologação, com identificação própria e sem integração de deploy.

1. Baixe o ZIP e o checksum do commit aprovado. Compare o SHA-256 antes de extrair.
2. Confira o commit em `app/BUILD_INFO.json` no ZIP extraído. Execute `node scripts/verifyArtifact.js <diretório-extraído>/app <commit> <sha256-do-manifesto>`. Use o manifesto do artefato aprovado como referência independente.
3. Valide Node 22 e a configuração no ambiente de homologação. Faça uma cópia externa verificável da aplicação e do SQLite.
4. Após autorização, instale o artefato e confira `/health`, o log de inicialização e os arquivos em disco. A identidade em `/health` representa o manifesto declarado. A verificação de arquivos é uma checagem adicional contra alterações manuais.
5. Em caso de falha, preserve logs e dados recentes. Valide a compatibilidade de esquema antes de reutilizar o artefato anterior. Restaure o banco apenas com autorização, processo parado e após ensaio em cópia.

Para ensaiar recuperação, extraia o backup em diretório restrito, valide o SHA-256 e produza um SQLite independente com a API de backup. Abra a cópia em modo somente leitura e execute `integrity_check` e `foreign_key_check` antes de testar migrações. O bundle do GitHub pode ser verificado com `git bundle verify` a partir de um repositório e recuperado em outro diretório com `git clone <caminho-do-bundle>`.

O teste de rollback em `test/reconciliation.test.js` usa dois SQLite temporários. Ele verifica a recusa de checksum inválido, a restauração com checksum correto e a recuperação do estado anterior pelo backup de emergência.

Na Fase 2, rode `node scripts/checkFinanceReconciliation.js <copia.sqlite>` antes e depois da migração. O comando abre em modo somente leitura, retorna dados agregados e usa código 2 quando saldo materializado ou aritmética do ledger divergem. A migração 93 preserva os lançamentos históricos e passa a exigir chave nos novos. Antes de um rollback do código, confira a compatibilidade com esse trigger. Com tráfego financeiro após a migração, preserve o SQLite atual e planeje a recuperação dos lançamentos novos antes de qualquer restauração. O ensaio deve usar cópias isoladas.

Se já houve escrita após a migração, interrompa as escritas antes de decidir a reversão e faça um backup SQLite consistente do estado mais recente. Registre o último ID do ledger, o checksum e as contagens de pedidos e auditoria. Em cópia, confira a presença dos lançamentos novos, das chaves, dos saldos e dos estados vinculados. Use código compatível com o esquema 93 ou prepare uma correção para avançar mantendo o banco atual. O executável anterior ao 93 não deve voltar a escrever nesse esquema. Restaurar o snapshot pré-migração perderia lançamentos confirmados. Reaplicar somente o ledger também perderia estados relacionados. A promoção de qualquer recuperação em produção depende de autorização.

### Retenção dos snapshots

- Em produção, `backupDatabase` usa `VACUUM INTO` em uma conexão somente leitura, incluindo transações confirmadas que ainda estejam no WAL. O snapshot temporário passa por `quick_check`. Só publique o gzip após o SHA-256 do conteúdo descompactado coincidir com o do snapshot. A recuperação aceita `.sqlite` e `.sqlite.gz`.
- `npm run backup:plan` lista os três snapshots gerenciados mais recentes, os pontos de migração, deploy e recuperação, o manual e arquivos desconhecidos como protegidos. A ordenação usa a data do nome. Os demais entram na fila de arquivamento. O log alerta a partir do primeiro excedente ou de 80% do orçamento.
- `BACKUP_MAX_BYTES` limita os arquivos diretos de `data/backups` e `data/manual-download` a 240.000.000 bytes por padrão. Se faltar espaço no orçamento, a criação de backup falha antes de operações que dependem dele. Meça o tamanho total da aplicação, o volume dos snapshots brutos existentes e o pico de disco do temporário SQLite antes de ativar. Inspecione `.retention-lock` ou `.pending-*` remanescentes somente após confirmar a ausência de um backup em andamento.
- O plano não retira arquivos. Antes de uma retirada autorizada, arquive em Age no computador e no pendrive. Recupere separadamente de cada destino e compare os SHA-256 do original e do pacote, esquema, `integrity_check`, `foreign_key_check`, contagens e hashes das tabelas financeiras. Reconcilie a lista com o inventário atualizado imediatamente antes da retirada.
- Para substituir protegidos brutos por gzip, compacte e ensaie a recuperação em cópias isoladas de cada arquivo. A troca posterior exige autorização específica, Age validado nos dois destinos e espaço temporário para os dois formatos.

### Backup após a última escrita

1. Em janela autorizada, confirme a ausência de eventos e operações financeiras em curso. Interrompa entradas Discord e HTTP, agendamentos e demais escritores. Confirme que todos os processos e instâncias estão parados. Registre a hora da última escrita e o último ID confirmado no ledger.
2. Faça o backup integral pela API oficial. Registre tamanho, duração e SHA-256 do arquivo entregue. Preserve SQLite e os WAL/SHM presentes como um conjunto. Se a transferência exceder o limite ou falhar, aplique o procedimento de abortar do checklist.
3. Guarde o conjunto sem alterações. Em cópia isolada, mantenha os nomes correspondentes de SQLite, WAL e SHM. Abra essa cópia com SQLite e gere um snapshot independente com a API de backup ou `VACUUM INTO`. Não use `immutable=1` para normalizar um conjunto que possa conter WAL. Verifique integridade, chaves estrangeiras, esquema, ledger e saldos. Guarde o SHA-256 e teste as cópias Age em dois destinos.
4. Para ensaiar o retorno, use `npm run restore:db -- <snapshot.sqlite[.gz]> CONFIRMAR BOT_PARADO` com destino isolado. O comando aceita snapshots independentes e recusa auxiliares. Preserve o ponto de corte e o SQLite consistente mais recente durante o procedimento.

Em uma criação nova, `VERSION=latest` entregou Node 26.13.1. Uma criação nova com `VERSION=22` entregou Node 20.20.2. O seletor do provedor inicia o bootstrap. O bootstrap baixa o Node 22.23.5 oficial Linux x64, valida SHA-256 antes de extrair, confirma a versão e instala as dependências do app com o lockfile e `--engine-strict`. A dependência de tar com suporte a xz já foi verificada no provedor. O arquivo `.node-version` é a referência de versão do CI. [Versões da Discloud](https://docs.discloud.com/configurations/discloud.config/versions) · [Release oficial do Node](https://nodejs.org/en/blog/release/v22.23.5)

O ZIP contém um manifest npm mínimo na raiz e o aplicativo completo em `app/`. O bootstrap executa o app a partir da raiz do ZIP, onde a Discloud armazena o `.env` e onde o banco relativo continua resolvendo. Os módulos nativos ficam em `app/node_modules`. Ao revisar o Node, confira o release oficial, atualize `.node-version` e o SHA-256 do Linux x64 juntos e repita CI, instalação em uma homologação limpa e reinicialização com a base sintética. Não use aliases flutuantes para o processo do aplicativo.

No painel autenticado do aplicativo, confirme repositório, branch acompanhada e estado do Auto Deploy. O GitHub exibe o workflow de CI e os webhooks do repositório, enquanto a integração por OAuth também é configurada na Discloud. Registre a evidência de ambas as pontas antes de autorizar o primeiro push. [Integração GitHub da Discloud](https://discloud.com/github)

Com Docker disponível, crie a imagem de homologação de um checkout limpo usando somente o conteúdo versionado. Use Bash ou PowerShell 7.4+ para preservar o TAR binário:

```text
git archive --format=tar HEAD | docker build -f test/linux/Dockerfile -t notag-homologacao -
docker run --rm --network none notag-homologacao
```

A instalação das dependências acontece no build. A execução fica sem rede externa, volumes ou credenciais reais. O ensaio de ciclo de vida usa um SQLite descartável e simula o login do Discord enquanto usa o servidor HTTP real em loopback. O Linux recebe SIGTERM do sistema. No Windows o fixture aciona o mesmo handler por IPC.

No WSL2, extraia um `git archive` em diretório próprio no sistema Linux e instale a distribuição verificada de Node 22 no diretório de ensaio. Execute `npm ci --engine-strict` durante a preparação. Rode os testes com usuário sem privilégios, ambiente limpo e namespace de rede com apenas loopback. Registre versão do Node, ABI, glibc, integridade do SQLite e a execução do teste de SIGTERM. A versão de Linux observada na produção serve de referência para a compatibilidade de módulos nativos.

## Plano consolidado de publicação futura

Estado do plano em 30/11/2026. A integração, a janela de manutenção, o deploy e uma eventual restauração em produção dependem de aprovação explícita. O Auto Deploy fica desativado. Use a capacidade de homologação permanente já disponível.

### Revisão e cadeia de integração

| Ordem | Candidata | Base da revisão | Conteúdo |
| --- | --- | --- | --- |
| 1 | [PR #1](https://github.com/hlinha75-creator/notag25092026/pull/1) | `main` | Reconciliação, runtime fixado e proteção da publicação |
| 2 | [PR #2](https://github.com/hlinha75-creator/notag25092026/pull/2) | `codex/refatoracao-estrutural` | Proteção financeira e migração 93 |
| 3 | [PR #3](https://github.com/hlinha75-creator/notag25092026/pull/3) | `codex/fase-2-protecao-financeira` | Agendamento, expiração e métricas |
| 4 | [PR #4](https://github.com/hlinha75-creator/notag25092026/pull/4) | `codex/fase-3-agendamento` | Extrações e contratos |
| 5 | [PR #5](https://github.com/hlinha75-creator/notag25092026/pull/5) | `codex/fase-4-despacho` | Catálogo, classificação e kit de homologação |
| 6 | `codex/fase-6-plano-publicacao` | `codex/fase-5-catalogo` | Plano de corte, observação e recuperação |

1. Antes da integração, compare o SHA da `main` atual e os diffs dos drafts com as revisões aprovadas. Confirme a proteção da branch, o CI obrigatório e a configuração da Discloud. Registre quem aprova a integração, quem aprova o corte e quem pode autorizar rollback.
2. Com autorização, integre da base para o topo e reaponte o draft seguinte para a `main` a cada passo. Preserve a ancestralidade dos commits quando a política permitir. Se a política exigir squash, reproduza somente o delta do PR seguinte sobre a nova `main` em uma candidata e confira o conteúdo e o CI antes de integrar. Exija o CI no SHA resultante de cada integração.
3. Preserve o artefato intermediário que já inclui a Fase 2 e valide-o como opção de retorno para esquema 93. O candidato anterior à migração continua útil para o cenário sem novas escritas e com restauração expressamente aprovada. Capture o pacote que está efetivamente em produção para este cenário.
4. Planeje um único corte para o artefato final aprovado. Baixe os ZIPs, hashes e manifestos pelo CI, confira os arquivos extraídos e guarde cópias verificáveis fora da retenção temporária de artifacts. Homologue o SHA final com a variante sintética, Node fixado, instalação estrita, SQLite, reinício, backups e a suíte completa.

### Corte e verificação da migração

1. Defina a janela, o responsável por autorizar continuação e o canal de registro do incidente. Durante a janela autorizada, interrompa todos os escritores da aplicação, inclusive Discord, HTTP e rotinas agendadas. Confirme a ausência de uma segunda instância.
2. Gere uma cópia SQLite consistente depois da última escrita, usando a API de backup. Registre SHA-256, versão do esquema, último ID do ledger, totais de pedidos e auditoria e resumo de `scripts/checkFinanceReconciliation.js`. Valide `integrity_check` e `foreign_key_check` em cópia. Confirme disponibilidade do artefato efetivo anterior e do backup externo verificado.
3. Em uma cópia isolada desse ponto de corte, aplique a migração com o binário candidato. Compare registros financeiros por hash e contagem. Use o ponto atual como referência e mantenha identificáveis os 42 débitos e nove negativos históricos do inventário original. Investigue variações antes de prosseguir. Confira a versão 93, o índice de idempotência e a rejeição de lançamentos novos sem chave. Preserve as chaves nulas históricas.
4. Após autorização de deploy, instale o artefato escolhido. Confirme commit, SHA do manifesto, Node e estado de SQLite em `/health` e nos logs. Verifique arquivos em disco pelo manifesto aprovado. Faça smoke tests autorizados de Discord, OAuth e papéis, web, eventos e consultas financeiras usando contas e dados adequados ao ensaio. Reserve operações que movimentam saldo para a homologação sintética.
5. Acompanhe a janela de inicialização, ao menos dois ciclos dos jobs horários e a próxima rotina diária de backup. Compare RSS, CPU, p99 do event loop, falhas e duração dos jobs, ciclos ignorados e tamanho das coleções temporárias com o baseline anterior disponível. Use os alertas existentes de RSS em 350, 400 e 450 MB como sinais para inspeção. Interrompa a progressão se identidade, integridade, permissões, invariantes financeiras ou retenção divergirem.

### Rollback e preservação das escritas

1. Pare os escritores. Preserve logs, horário, commits, manifestos e o SQLite mais recente por backup consistente. Registre o último ID do ledger, a janela desde o corte e os estados vinculados de pedidos e auditoria. Faça todas as verificações em cópias restritas.
2. **Antes de haver novas escritas:** se o esquema novo estiver íntegro, prefira o artefato de retorno compatível com 93. Use o artefato anterior à migração com o snapshot pré-corte somente se tiver confirmado ausência de novas escritas, compatibilidade e autorizado a restauração.
3. **Após qualquer escrita ou quando houver dúvida:** mantenha o estado mais recente no esquema 93. Compare no backup os lançamentos, saldos, chaves, pedidos, auditorias e demais mudanças vinculadas ao período. Teste a reabertura com o artefato intermediário da Fase 2. Se o ensaio falhar, mantenha a pausa de escritas e prepare uma correção compatível com o esquema 93. Uma restauração de ponto anterior exige um procedimento de recuperação que inclua as dependências das escritas, validado em cópia e aprovado separadamente.
4. Reabra o tráfego somente após confirmar integridade, compatibilidade, identidade do artefato e os smoke tests aplicáveis. Registre o resultado da decisão, o checkpoint restaurado e os hashes. Preserve tanto o backup pré-corte quanto o backup mais recente.

O ensaio anterior em homologação demonstrou a preservação de crédito, débito, saldo, pedido pago e auditoria a partir de um backup no esquema 93. Efeitos externos já enviados ao Discord precisam de verificação operacional. O teste de rollback em cópia, o CI e a homologação são evidências de preparação. O aceite da Fase 6 requer a futura confirmação de versão e comportamento em produção.

## Arquivamento dos snapshots SQLite

Consulte [o dimensionamento e o procedimento do arquivador](docs/BACKUP-ARQUIVAMENTO.md) para configurar destinos, validar cópias e operar os alertas. O arquivador precisa ser habilitado explicitamente e a autorização para produção é separada.
