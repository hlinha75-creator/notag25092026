# Auditoria técnica e plano de refatoração estrutural

Data da auditoria: 26/11/2026
Escopo: código-fonte, configuração, dependências, SQLite, Git/GitHub, Discloud, documentação, testes e histórico de tarefas.
Estado: diagnóstico concluído; refatoração não iniciada.

## 1. Resumo executivo

O principal fator das regressões não é um erro isolado. O projeto perdeu uma fonte de verdade única entre o Git, o worktree local e a Discloud.

Há 34 alterações locais não consolidadas (23 arquivos modificados, 1 removido e 10 não rastreados). Parte dessas alterações foi copiada diretamente para o contêiner da Discloud depois que uploads falharam. A produção é, portanto, um estado híbrido: alguns arquivos coincidem com o worktree não commitado, outros diferem do worktree e do `HEAD`, e alguns arquivos de correção não existem em produção. O endpoint `/health` informa somente disponibilidade, sem versão ou commit.

Esse cenário explica regressões já observadas: uma correção existe localmente e passa nos testes, mas o processo em produção continua executando código anterior; ou um patch manual em produção desaparece no próximo deploy. O histórico da campanha de 900m/anúncio da temporada e o histórico financeiro comprovam ambos os mecanismos.

Os 95 testes atuais passam e 189 arquivos JavaScript passam na verificação de sintaxe. Isso é positivo, mas valida apenas o worktree local atual. Não comprova que a mesma versão está implantada. Também não há proteção de branch, PRs, identificação de commit em produção, cobertura medida ou teste automatizado de artefato de deploy.

O banco de produção passou em `integrity_check`, não possui violações de chave estrangeira e o saldo materializado coincide com o último lançamento do ledger. Porém, o histórico contém 42 débitos que excederam o saldo anterior e ainda existem 9 saldos negativos. Os saldos negativos podem incluir operações administrativas intencionais; não devem ser alterados sem análise individual e autorização. A raiz estrutural é que as invariantes financeiras estão majoritariamente no serviço, não no banco, e o ledger não possui chave de idempotência obrigatória.

## 2. Linha de base observada

### 2.1 Git e worktree

- Branch ativa: `codex/guild-cleanup`, em `680d4ed`, alinhada a `origin/codex/guild-cleanup`.
- Worktree: 34 caminhos alterados; diff rastreado de 468 inserções e 213 remoções.
- `main` local: `6942051`, quatro commits à frente de `origin/main`.
- `origin/main`: `9f9d64d`.
- A branch remota `codex/guild-cleanup` está sete commits à frente do `main` remoto.
- Não há pull requests no repositório.
- O `main` do GitHub não possui proteção de branch.
- O workflow de CI existe, mas só é disparado em push para `main` ou PR contra `main`; um push isolado na branch de trabalho não o executa.

### 2.2 Produção Discloud

- Aplicação `notag`: online durante a auditoria.
- Uso observado: 124,3 MB de 512 MB.
- Runtime observado: Node.js `v20.20.2`.
- Runtime declarado no `package.json`: Node.js `>=22.12.0`.
- Runtime local dos testes: Node.js `v22.22.3`.
- `discloud.config` usa `VERSION=latest`, que não fixa nem comprova a versão real.
- `/health` respondeu 200 e confirmou Discord e banco prontos, mas não informou versão, commit, build ou data de deploy.

### 2.3 Comparação por SHA-256

| Arquivo | Produção | Worktree local | `HEAD` |
|---|---:|---:|---:|
| `src/index.js` | `a267819eb344` | `54c550656096` | `e0cc1be73243` |
| `src/modules/finance/finance.repository.js` | `e7cea92d78dc` | `e7cea92d78dc` | `745d00105f0d` |
| `src/modules/finance/finance.service.js` | `f52d0291c45c` | `f52d0291c45c` | `1b42f8760ba5` |
| `src/config/discordClientOptions.js` | `b7c2c0d9aca8` | `b7c2c0d9aca8` | ausente |
| `src/modules/setup/retiredContent.service.js` | ausente | `5285e4248c76` | ausente |
| `package.json` | `7267461fb3db` | `91f5c08ad737` | `c35c26581c83` |

Conclusão: produção não corresponde a um commit recuperável.

### 2.4 Banco de produção (somente leitura, dados agregados)

- `PRAGMA integrity_check`: `ok`.
- `PRAGMA foreign_key_check`: 0 violações.
- Migrações: 90 aplicadas; versão máxima 90, igual ao código local atual.
- Divergências entre `balances.balance` e o último `balance_transactions.after_balance`: 0.
- Referências financeiras duplicadas detectadas pela combinação usuário/tipo/referência: 0.
- Débitos históricos maiores que o saldo anterior: 42.
- Saldos negativos atuais: 9.
- Saques em estado `requested` ou `approved`: 4.

Nenhum dado foi modificado durante essas verificações.

## 3. Catálogo das funcionalidades a preservar

### 3.1 Discord

- Registro, entrada, saída, onboarding, cargos e vinculação de contas.
- Dezenove comandos slash ativos: `setup`, `notificacoes`, `cartilha`, `sincronizar_builds`, `saldo`, `saldosgeral`, `temporada`, `registro`, `escala_callers`, `verificar_membros`, `ausentes_guild`, `mesclar_contas`, `publicar_rank`, `exportar`, `importar`, `sincronizar_albion`, `inativos`, `give` e `verificacao_guild`.
- Comandos de mensagem `!roamingspring` e `!noguildmember` presentes somente no worktree ainda não consolidado.
- Eventos, templates, composições, inscrições, voz, lembretes, revisão, loot split e pagamentos.
- Salas de voz temporárias, controle de acesso e limpeza de duplicatas.
- Saldos, ledger, saques, depósitos, pedidos de pagamento, reversões e importação/exportação CSV.
- Rankings Albion, killfeed, killboard, fama, dados operacionais e relatórios.
- Campanhas, sorteios, missões, marketplace, avisos, regras e rotinas de membros.

### 3.2 Web

- Landing page, cartilha, rotina, minigame, killboard e páginas públicas de sorteio.
- OAuth Discord para staff, entrada e portal do membro.
- Dashboard da staff, portal, participação em eventos, financeiro, regear, ping-content, primetime e intelligence.
- APIs públicas de rankings/killboard e APIs autenticadas com verificação de origem e CSRF.
- Cabeçalhos de segurança observados em produção: CSP restritiva, HSTS, `nosniff`, proteção de frame e política de opener.

### 3.3 Operação e dados

- SQLite em WAL, chaves estrangeiras habilitadas e `busy_timeout` de 5 s.
- Noventa migrações versionadas.
- Backup antes de inicialização, migrações e operações financeiras críticas.
- Restore manual exige confirmações explícitas e executa `integrity_check`.
- GitHub Actions com `npm ci`, testes, sintaxe e verificação de arquivos proibidos.

### 3.4 Comportamentos críticos já cobertos por testes

- Fluxo local de evento, voz, loot split, aprovação, ledger, saque e depósito.
- Bloqueio de saque duplicado e de saque acima do saldo no código atual.
- Não repetição de sorteios e reações.
- Recuperação de rate limit 429 do Albion.
- Remoção de campanha/anúncio aposentado e prevenção de republicação no worktree.
- Deduplicação de gatilho de voz temporária.
- Cache limitado do Discord e tolerância a `ENFILE` no monitor.
- Sessões assinadas, expiração, OAuth state, CSRF e autorização das APIs web.

## 4. Achados

### AUD-001 — Produção sem fonte de verdade recuperável

- Gravidade: crítica.
- Evidência: hashes da seção 2.3; produção mistura arquivos iguais ao worktree não commitado, arquivos diferentes de worktree e `HEAD`, e arquivos ausentes.
- Histórico relacionado: os uploads da proteção financeira falharam e dois módulos foram copiados diretamente para o contêiner; a remoção do anúncio antigo permaneceu local e a produção continuou com o publicador antigo.
- Causa raiz: deploy não é derivado de commit/artefato imutável e patches manuais não são reconciliados no Git.
- Impacto: correções reaparecem, rollback não é determinístico e o próximo deploy pode apagar hotfixes.
- Correção definitiva: proibir alteração manual de código em produção; gerar artefato a partir de commit; gravar commit/build no artefato; comparar hash antes e depois do deploy.
- Risco da correção: escolher o baseline errado pode descartar uma correção que só existe em produção. É obrigatório preservar primeiro uma cópia do código e do banco ativos.

### AUD-002 — Alterações críticas não commitadas e misturadas

- Gravidade: alta.
- Evidência: 34 caminhos alterados, envolvendo finanças, eventos, voz, memória, comandos, migração, documentação e testes.
- Causa raiz: várias intervenções foram acumuladas na mesma branch/worktree sem checkpoints temáticos.
- Impacto: revisão difícil, conflitos, deploy parcial e impossibilidade de atribuir uma regressão a uma mudança.
- Correção definitiva: reconciliar e classificar o diff atual; criar a branch exclusiva somente depois do inventário; dividir commits por domínio e com teste associado.
- Risco: criar/trocar branch agora sem registrar a linha de base pode apenas mover a mistura para outro nome.

### AUD-003 — Ausência de identidade de versão em produção

- Gravidade: alta.
- Evidência: `/health` não inclui commit; `RELEASE.json` informa apenas `1.45`; `discloud.config` usa `VERSION=latest`.
- Causa raiz: build não injeta metadados do Git.
- Impacto: não é possível provar qual correção está ativa nem automatizar rollback.
- Correção definitiva: gerar `BUILD_INFO.json` no CI com commit, branch, data e versão; expor campos não sensíveis em `/health` e no log de inicialização.
- Risco: baixo; não incluir URL privada, tokens ou dados do host.

### AUD-004 — Runtime de produção incompatível com o contrato do projeto

- Gravidade: alta.
- Evidência: produção usa Node 20.20.2; `package.json` exige `>=22.12.0`; CI e testes locais usam Node 22.
- Causa raiz: `VERSION=latest` não fixa o runtime esperado e não há validação no startup.
- Impacto: diferenças de API, comportamento e binários nativos de `better-sqlite3`; testes podem passar em um runtime diferente do deploy.
- Correção definitiva: fixar versão compatível na Discloud, validar `process.versions.node` na inicialização e usar a mesma versão em CI/local/produção.
- Risco: rebuild de dependências nativas; exige teste do artefato e rollback preparado.

### AUD-005 — Invariantes financeiras dependem demais do código de aplicação

- Gravidade: crítica para integridade financeira.
- Evidência:
  - 42 débitos históricos excederam o saldo anterior.
  - `balances.balance` não possui `CHECK` de política.
  - `balance_transactions` não possui chave única de idempotência.
  - `applyBalanceTransaction` é exportada e pode ser chamada fora de `transaction()`; o modal administrativo faz isso em `src/interactions/modals.js:855`.
  - O modal permite saldo negativo mediante texto `CONFIRMAR` em `src/interactions/modals.js:850-863`.
- Estado atual: ledger e saldo materializado estão consistentes; não há referência duplicada detectada; existem 9 saldos negativos que precisam de classificação antes de qualquer correção.
- Causa raiz: transição de saldo, ledger, política de negativo e idempotência não estão encapsulados em uma única fronteira obrigatória.
- Impacto: reprocessamento ou chamada nova pode duplicar crédito/débito; regressões voltam mesmo que uma interface específica tenha validação.
- Correção definitiva: comando único de ledger sempre transacional; chave de idempotência obrigatória; atualização condicional de estado; política explícita para saldo negativo; reconciliação automática e alertas.
- Risco: migração financeira exige snapshot, dry-run, reconciliação e rollback; não criar `CHECK balance >= 0` antes de classificar os 9 negativos.

### AUD-006 — Dependência transitiva com vulnerabilidades conhecidas

- Gravidade: alta.
- Evidência: `npm audit` encontrou `undici@6.28.0` vulnerável, incluindo DoS e falha de validação TLS; correção disponível em versões posteriores.
- Origem: dependência transitiva do ecossistema Discord.
- Impacto: disponibilidade e, em cenário aplicável, validação de certificado.
- Correção definitiva: atualizar primeiro `discord.js`/lockfile em branch isolada e confirmar `undici >= 6.29.1`; executar suíte completa e smoke test do Gateway/OAuth.
- Risco: atualização de Discord.js pode alterar comportamento de API; não aplicar `npm audit fix --force` sem revisão.

### AUD-007 — CI insuficiente como barreira de deploy

- Gravidade: alta.
- Evidência: branch principal desprotegida; nenhum PR; CI não roda em push para a branch de trabalho; produção não exige CI verde.
- Causa raiz: fluxo operacional permite deploy do diretório local.
- Impacto: código não revisado, dirty ou sem testes pode chegar à produção.
- Correção definitiva: proteção de `main`, PR obrigatório, checks exigidos, job em branches de refatoração, artefato versionado e deploy manual aprovado a partir desse artefato.
- Risco: pode bloquear urgências; prever procedimento documentado de hotfix com reconciliação obrigatória.

### AUD-008 — Agendador evita sobreposição por grupo, não por tarefa

- Gravidade: média/alta.
- Evidência: `src/runtime/taskScheduler.js:15-26` guarda apenas `running` por grupo; várias tarefas são executadas no startup e também em grupos distintos em `src/index.js:148-202`.
- Exemplos: missões, killfeed, campanhas, regras obrigatórias, backups e limpezas.
- Causa raiz: lock local ao intervalo, sem identidade global de job ou lease persistente.
- Impacto: startup lento ou múltiplas instâncias podem processar a mesma tarefa simultaneamente; efeitos Discord e banco podem duplicar.
- Correção definitiva: registro central de jobs, mutex por chave, idempotência persistente e, para múltiplas instâncias, lease no SQLite.
- Risco: locks mal projetados podem impedir reexecução após falha; usar expiração e observabilidade.

### AUD-009 — Estado temporário em memória sem expiração uniforme

- Gravidade: média.
- Evidência: Maps globais para drafts/previews em finanças, depósito, eventos, CSV, fama, guild verification, onboarding e outras áreas. Muitos são removidos apenas quando consumidos/cancelados.
- Causa raiz: cada módulo implementou seu próprio armazenamento temporário.
- Impacto: drafts abandonados permanecem até reinício; reinício perde fluxos ativos; crescimento gradual de memória.
- Correção definitiva: serviço comum de estado efêmero com TTL, limite, métricas e limpeza; persistir fluxos que precisam sobreviver a restart.
- Risco: TTL curto pode invalidar interação legítima; definir por fluxo e testar expiração.

### AUD-010 — Erros silencenciados e logs não estruturados

- Gravidade: média/alta.
- Evidência: 142 ocorrências exatas de `.catch(() => {})` em `src`; 116 chamadas diretas de `console.log/warn/error`.
- Causa raiz: operações best-effort e tratamento de erro foram adicionados localmente sem política comum.
- Impacto: falhas de cargo, mensagem, DM, limpeza e sincronização podem ficar invisíveis; diagnóstico depende de texto livre.
- Correção definitiva: logger estruturado com evento, domínio, operação, IDs técnicos e erro; classificar explicitamente erros esperados; métricas para falhas silenciosas.
- Risco: excesso de logs e dados pessoais; aplicar redaction e níveis.

### AUD-011 — Arquivos monolíticos e roteadores centrais extensos

- Gravidade: alta para manutenção.
- Evidência: `events.service.js` 3.952 linhas; `migrate.js` 2.748; `buttons.js` 2.465; `dashboard.js` 1.398; `server.js` 1.274; `events.repository.js` 1.107; `modals.js` 1.034.
- Causa raiz: funcionalidades novas foram anexadas a roteadores/serviços centrais.
- Impacto: alta superfície de conflito, revisão difícil e maior chance de uma mudança afetar fluxos não relacionados.
- Correção definitiva: extrair por domínio e caso de uso, mantendo adaptadores atuais; não reescrever módulos estáveis.
- Risco: extração grande pode mudar ordem/estado; fazer um domínio por vez com testes de caracterização.

### AUD-012 — Duplicação comprovada

- Gravidade: média.
- Evidência por blocos idênticos:
  - retry de `guild.members.fetch()` copiado em quatro módulos de membros/Albion;
  - parser CSV copiado entre `fame.service.js` e `weekly.service.js`;
  - `escapeHtml` repetido em diversos geradores;
  - `showModal` repetido em buttons/selects;
  - `lochMarket.service.js` e `springHideout.service.js` compartilham grandes blocos do mesmo fluxo;
  - normalização de nomes aparece em 18 módulos, com risco de regras diferentes.
- Causa raiz: ausência de utilitários e serviços compartilhados estáveis.
- Impacto: uma correção é aplicada em uma cópia e não nas demais.
- Correção definitiva: consolidar somente duplicações semanticamente equivalentes e cobertas por testes; separar utilitários Node dos utilitários browser.
- Risco: funções de mesmo nome nem sempre têm a mesma regra; comparar contrato antes de unificar.

### AUD-013 — Código possivelmente morto/legado ainda documentado ou testado

- Gravidade: média.
- Evidência: nove módulos backend não são alcançáveis a partir de `src/index.js`: `weekly`, `massRaffle`, `idleGame` (service/repository), `memberPanel`, `objectives`, `hideoutDefense`, `channelAudit` e `channelRenamer`. Alguns são usados apenas por scripts/testes; `hideoutDefense` tem testes extensos, mas não está conectado ao runtime.
- Documentação conflitante: `docs/COMANDOS.md` ainda lista comandos como `/objetivo`, `/list`, `/renomear_canais`, `/auditar_canais` e antigos agrupamentos Albion que não estão nas 19 definições ativas.
- Causa raiz: retirada parcial de funcionalidades e documentação sem verificação de alcance.
- Impacto: manutenção em código que não executa, falsa confiança de testes e risco de reativação acidental.
- Correção definitiva: classificar cada módulo como ativo, ferramenta, arquivado ou removível; só remover após confirmação do usuário e busca de uso em scripts/deploy.
- Risco: require dinâmico ou operação manual pode não aparecer no grafo estático.

### AUD-014 — Configuração espalhada e validação incompleta

- Gravidade: média/alta.
- Evidência: `ids.js` contém dezenas de IDs fixos; há IDs adicionais em `events.service.js`, `operations.service.js`, `panels.js`, `constantPlayersRaffle.service.js` e `channelRenamer.js`; `env:check` valida apenas presença de sete variáveis.
- Causa raiz: configuração cresceu dentro dos módulos.
- Impacto: ambiente novo pode iniciar com combinação incorreta; troca de guild/canal exige procurar código.
- Correção definitiva: schema único de configuração com tipos, IDs, URLs, intervalos e relações; falhar cedo em produção; separar catálogo estável de armas/emojis de configuração operacional.
- Risco: mover IDs sem mapear aliases pode quebrar permissões e canais.

### AUD-015 — Backup existe, mas recuperação ainda depende do mesmo ambiente

- Gravidade: alta para continuidade.
- Evidência: em produção, backups antigos são removidos do diretório local após a retenção; checksum não é gerado por `backupDatabase`; o restore aceita backup sem `.sha256` e faz apenas `integrity_check`.
- Pontos positivos: `VACUUM INTO`, backup pré-migração/operações críticas, teste de abertura e restauração defensiva.
- Causa raiz: não há cópia externa automatizada nem manifesto de backup.
- Impacto: perda do contêiner/SSD pode levar banco e backups juntos; não há prova criptográfica obrigatória do arquivo restaurado.
- Correção definitiva: cópia externa aprovada, checksum e manifesto, teste periódico de restore em cópia, RPO/RTO documentados.
- Risco: backups contêm dados pessoais; criptografar e controlar acesso.

### AUD-016 — Superfície web precisa de hardening operacional

- Gravidade: média.
- Evidência: servidor HTTP próprio não possui rate limiter global; endpoints públicos podem acionar consultas; `serveFile` usa comparação textual `startsWith(PUBLIC_DIR)` em vez de contenção por caminho relativo.
- Proteções comprovadas: CSP forte, cookies `HttpOnly`/`SameSite=Lax`/`Secure` em produção, OAuth state, CSRF e checagem de `Origin`; nenhuma credencial real rastreada foi encontrada; os valores detectados pelo scanner são fixtures de teste.
- Frontend: há muitos sinks `innerHTML`, mas os fluxos inspecionados aplicam escaping e a CSP bloqueia scripts inline. Não foi comprovado XSS explorável nesta auditoria.
- Correção definitiva: rate limit por rota/IP/usuário, helper seguro de path containment, teste automatizado de traversal, lint para sinks DOM e revisão de qualquer novo `innerHTML`.
- Risco: rate limit pode afetar integrações legítimas; calibrar com métricas.

### AUD-017 — Dependências e lockfile exigem atualização controlada

- Gravidade: média além da vulnerabilidade de AUD-006.
- Evidência: atualizações disponíveis para `@discordjs/builders`, `discord.js`, `better-sqlite3`, `dotenv`, `libsodium-wrappers` e `opusscript`.
- Causa raiz: ausência de rotina periódica de atualização.
- Impacto: vulnerabilidades, incompatibilidade futura e divergência de runtime.
- Correção definitiva: atualização em lotes pequenos, começando por patches/minors; majors em branches separadas; testes de voz, SQLite e Gateway.
- Risco: `better-sqlite3` e áudio possuem componentes nativos.

### AUD-018 — Qualidade automatizada não mede cobertura nem complexidade

- Gravidade: média.
- Evidência: `test:coverage` executa o mesmo runner de testes e não produz cobertura; não há ESLint/formatter/check de complexidade; CI não testa o pacote de deploy.
- Impacto: 95 testes podem deixar áreas críticas sem execução e não impedem aumento dos monólitos.
- Correção definitiva: cobertura nativa do Node com limites graduais, lint, `git diff --check`, auditoria de dependências, validação de configuração e smoke test do artefato.
- Risco: limite alto imediato gera ruído; começar registrando baseline e aumentar por domínio.

### AUD-019 — Migrations concentradas em um único arquivo

- Gravidade: média.
- Evidência: 90 migrações e 2.748 linhas em `src/database/migrate.js`.
- Causa raiz: todas as evoluções de esquema e correções de dados foram acumuladas no mesmo módulo.
- Impacto: conflitos frequentes, revisão difícil e risco de uma correção histórica ser alterada.
- Correção definitiva: congelar migrações aplicadas, carregar arquivos imutáveis por versão e testar upgrade desde snapshots suportados.
- Risco: mudar o executor pode afetar bancos existentes; preservar tabela e versões atuais.

### AUD-020 — Listeners não estão duplicados por nome de comando, mas o dispatcher é fragmentado

- Gravidade: baixa/média.
- Evidência: não há nomes slash duplicados. Existem 2 listeners de `guildMemberAdd` e 4 de `voiceStateUpdate`, todos com responsabilidades diferentes; `messageCreate` dispara seis handlers em paralelo sem dispatcher declarativo.
- Conclusão: não há evidência suficiente para chamar esses registros de duplicidade funcional. O risco é coordenação e observabilidade.
- Correção definitiva: dispatcher por evento com handlers nomeados, isolamento de erro e métricas; preservar ordem onde ela for relevante.
- Risco: alterar ordem pode mudar comportamento; primeiro criar testes de caracterização.

## 5. Dependências entre funcionalidades

| Núcleo | Dependentes principais | Risco de mudança |
|---|---|---|
| `database/connection` e migrations | todos os repositories, finanças, eventos, web | muito alto |
| contas vinculadas | saldo, cadastro, rankings, membros, eventos | muito alto |
| ledger financeiro | loot split, saques, depósitos, campanhas, CSV, portal | crítico |
| eventos | interações, voz, lembretes, financeiro, web | crítico |
| configuração de IDs/permissões | Discord, OAuth, painéis, canais, cargos | alto |
| cliente Discord/cache | todos os listeners e serviços que fazem fetch | alto |
| scheduler | campanhas, rankings, limpeza, backups, missões | alto |
| autenticação web | dashboard, portal, onboarding, staff APIs | crítico |
| deploy/build | todas as correções | crítico |

## 6. Testes de regressão que devem existir antes das extrações

1. O mesmo saque não pode ser pago duas vezes, inclusive por duas requisições simultâneas.
2. O mesmo pagamento de evento/campanha não pode gerar dois lançamentos com a mesma idempotency key.
3. Falha entre atualização de saldo, ledger, status e audit log deve fazer rollback total.
4. Saldos negativos só podem ocorrer pela política administrativa explícita e auditada.
5. Reconciliação deve provar `balance == último after_balance` para todos os usuários.
6. Tarefa agendada em execução não pode começar novamente em outro grupo/instância.
7. Conteúdo aposentado não pode ser publicado por nenhum comando, startup ou scheduler.
8. Apenas um gatilho funcional de voz temporária deve existir após reinícios repetidos.
9. Rate limit Albion/Discord deve respeitar `Retry-After` sem acumular chamadas.
10. Drafts/previews devem expirar e liberar memória; fluxos persistentes devem sobreviver a restart.
11. Artefato deve conter `BUILD_INFO` igual ao commit aprovado.
12. `/health` deve reportar a mesma identidade do artefato, sem segredo.
13. Migração deve funcionar a partir de cópia do banco de produção e ser idempotente.
14. Backup deve abrir, passar integridade e restaurar em cópia com checksum confirmado.
15. Rotas autenticadas devem rejeitar sessão expirada, origem inválida, CSRF inválido e permissão revogada.
16. Arquivos estáticos devem rejeitar traversal e caminhos fora de `public`.

## 7. Plano de backup e recuperação

Antes da primeira alteração estrutural:

1. Exportar backup da aplicação e do SQLite da Discloud sem reiniciar nem alterar produção.
2. Calcular SHA-256 e criar manifesto com horário, tamanho, migration version e identidade do app.
3. Preservar uma cópia externa com acesso restrito; não commitá-la.
4. Baixar/preservar também o código híbrido atualmente em produção.
5. Restaurar o backup em diretório temporário e executar `integrity_check`, `foreign_key_check`, contagens críticas e suíte de migração.
6. Definir RPO inicial de 24 h e RTO operacional, depois ajustar com o usuário.
7. Para rollback de código, manter artefato anterior e comando documentado; para rollback de schema, preferir forward-fix e restore somente com o bot parado.
8. Nunca restaurar por cima do banco ativo com WAL/SHM presentes.

## 8. Arquitetura-alvo incremental

Não é recomendada uma reescrita. A direção proposta é manter CommonJS, Discord.js, HTTP nativo e SQLite enquanto se criam fronteiras claras:

```text
src/
  app/                 # bootstrap, lifecycle, dispatchers, build info
  config/              # schema e configuração validada
  domains/
    finance/           # use-cases, domain rules, repository
    events/
    members/
    albion/
    voice/
  adapters/
    discord/           # listeners, comandos e respostas
    web/               # rotas, auth, serializers
    sqlite/            # conexão, migrations, locks
  infrastructure/
    jobs/              # scheduler, leases e idempotência
    logging/           # logs estruturados/redaction
    backup/
  shared/              # utilitários comprovadamente comuns
```

Princípios:

- extrair adaptadores ao redor do comportamento atual;
- uma alteração estrutural por domínio;
- contrato e teste antes da movimentação;
- nenhuma remoção sem prova de não uso e autorização;
- toda operação com efeito externo deve ser idempotente ou possuir chave de deduplicação;
- toda alteração financeira deve passar por uma única transação de domínio.

## 9. Plano de execução proposto

### Fase 0 — Congelar e reconciliar a linha de base

- Preservar código e banco ativos da Discloud.
- Catalogar autoria/intenção dos 34 caminhos alterados.
- Criar a branch `codex/refatoracao-estrutural` a partir do commit atual somente depois do snapshot.
- Fazer commits de baseline separados por correção já existente, sem refatoração.
- Comparar cada commit com os hashes de produção.

Critério de aceite: todo arquivo em produção pertence a um commit conhecido ou está explicitamente descartado com justificativa.

### Fase 1 — Guardrails sem mudar regras de negócio

- Identidade de build/commit.
- Validação de configuração e runtime.
- CI em branch/PR, branch protection e artefato reproduzível.
- Lint, cobertura baseline, dependency audit e smoke test.
- Logs estruturados no bootstrap, deploy e jobs.

Critério de aceite: não é possível implantar um worktree dirty ou artefato sem identidade.

### Fase 2 — Proteção financeira

- Caracterização dos 9 saldos negativos.
- Idempotency key e transição condicional de status.
- Encapsular ledger em transação única.
- Testes concorrentes, rollback e reconciliação.
- Dry-run em cópia do banco de produção.

Critério de aceite: repetição da mesma operação não altera saldo e toda falha mantém banco consistente.

#### Evidências e decisões da Fase 2

- A base de referência tem 42 débitos acima do saldo disponível. São 33 pagamentos de saque e nove importações CSV. Todas as nove contas ainda negativas tiveram sua última transição para negativo em importação CSV. O saldo registrado de cada conta coincide com o último lançamento. A intenção das importações não é demonstrada pelo histórico.
- Reproduziram-se saldo gravado sem lançamento, status gravado sem auditoria e perda de rollback depois de `SQLITE_BUSY`. A fronteira usa transação imediata com savepoints e os estados financeiros agora exigem o estado anterior esperado.
- A migração 93 exige chave única para novos lançamentos. Nenhuma linha histórica foi reescrita. Saques e pedidos de pagamento usam o próprio identificador. Ajustes usam a interação, doações usam a mensagem de confirmação e lotes usam referência e participante. Uma prévia CSV com saldo divergente é recusada integralmente.
- Débitos além do saldo exigem a autorização explícita do ajuste administrativo, estorno por lista ou importação confirmada. Os nove negativos existentes e os 42 débitos históricos permanecem para análise separada. Créditos podem reduzir um negativo existente.
- O diagnóstico somente leitura `scripts/checkFinanceReconciliation.js` distingue exceções históricas de divergências aritméticas e de saldo materializado. Efeitos externos, como mensagens Discord, continuam após o commit e não têm garantia de entrega exatamente uma vez.
- O reprocessamento da recompensa da defesa comparava a conta principal atual com o identificador anterior já premiado. A comparação agora resolve os dois lados pelo vínculo atual. O teste com pagamento anterior e mudança de conta reproduziu e impediu o crédito duplicado.

### Fase 3 — Scheduler, concorrência e estado efêmero

- Registro central de jobs e mutex/lease.
- TTL comum para drafts/previews.
- Métricas de execução, atraso, falha e memória.

Critério de aceite: não há sobreposição comprovada e os Maps retornam ao baseline após expiração.

#### Evidências da Fase 3

- O teste controlado reproduziu uma tarefa simultânea quando o bootstrap e o timer dispararam durante a mesma execução. A mesma definição agora é compartilhada entre esses gatilhos e, para as regras obrigatórias, também pelo listener de voz. O bloqueio é por job e a falha libera a próxima tentativa.
- A confirmação de depósito continuava disponível após uma hora. Rascunhos e prévias migrados expiram em até uma hora por padrão, com varredura por um timer compartilhado. O assistente de evento tem quatro horas. Mesclagem, correção de loot e campanhas de inatividade preservam seus prazos específicos.
- O monitor de recursos registra contagens de execução relevante, falhas, sobreposições evitadas, atraso, duração, RAM e entradas temporárias. O ensaio com relógio controlado confirmou o retorno das coleções ao baseline. O bloqueio vale dentro de um processo. Múltiplas réplicas exigem coordenação adicional.

### Fase 4 — Extrações incrementais

- Separar primeiro dispatcher/listeners, depois finanças, eventos e web.
- Consolidar retries, parsing e normalização somente após testes de contrato.
- Dividir migrations sem alterar versões históricas.

Critério de aceite: mesmas respostas, registros e efeitos externos antes/depois, medidos por testes.

Na candidata, os contratos exercitam despacho, entrada de membro e voz, autorização, auditoria e notificação de saque, reaproveitamento de mensagem de evento, resposta HTTP e parsing. A divisão preservou byte a byte as 91 definições de migração com LF, na mesma ordem. SHA-256 das definições concatenadas `c8fb26d5dac58a817438244de9f7c0f797e63687a2a6190837365fc555052959`. As retentativas HTTP do Albion continuam centralizadas. As retentativas do gateway Discord tratam outro protocolo e ficam com sua política própria.

### Fase 5 — Limpeza autorizada

- Classificar os nove módulos não alcançáveis.
- Arquivar ou remover somente com autorização.
- Alinhar documentação com o catálogo real.

Critério de aceite: nenhuma funcionalidade ativa removida e documentação corresponde ao runtime.

O grafo CommonJS foi refeito a partir de `src/index.js`. A revisão incluiu imports em `src`, scripts npm, testes e caminhos de build. Os nove módulos permanecem versionados. A tabela registra o uso identificado e o status para futuras revisões.

| Módulo | Uso encontrado | Classificação |
| --- | --- | --- |
| `albion/weekly.service.js` | Nenhum import de entrada. O ranking ativo passa por `dailyPveRanking.service.js`. | Legado preservado |
| `giveaways/massRaffle.service.js` | Nenhum import de entrada. Sorteios ativos usam os serviços registrados no bootstrap. | Legado preservado |
| `idleGame/idleGame.service.js` | Nenhum import de entrada. | Legado preservado |
| `idleGame/idleGame.repository.js` | Importado apenas pelo serviço `idleGame`. | Dependência do legado preservado |
| `members/memberPanel.service.js` | Nenhum import de entrada. Perfil e onboarding atuais têm caminhos próprios. | Legado preservado |
| `objectives/objectives.service.js` | Nenhum import de entrada. O comando objetivo está ausente das definições ativas. | Legado preservado |
| `operations/hideoutDefense.service.js` | Exercitado em `financeIntegrity.test.js` e `notag.local.test.js`. | Histórico coberto por regressão |
| `setup/channelAudit.js` | Nenhum import de entrada. `scripts/auditChannels.js` tem implementação própria. | Legado preservado |
| `setup/channelRenamer.js` | Usado por `scripts/renameChannels.js` e por `channelAudit.js`. | Ferramenta manual ativa |

O catálogo em `docs/COMANDOS.md` lista as 19 definições ativas e os oito painéis fixos. A análise estática não cobre scripts externos ou uso manual fora do repositório. Qualquer arquivamento ou remoção depende de autorização específica.

### Fase 6 — Deploy controlado e rollback

- Deploy manualmente aprovado de artefato versionado.
- Backup verificado antes do deploy.
- Smoke tests de Discord, OAuth, banco, eventos e financeiro.
- Comparar commit/hash reportado com o aprovado.
- Janela de observação e rollback documentado.

Critério de aceite: comportamento testado em produção e versão comprovável.

O plano consolidado está em [DEPLOY.md](DEPLOY.md#plano-consolidado-de-publicação-futura). O candidato da Fase 2 serve de referência para o artefato de retorno compatível com o esquema 93. A validação em produção e o aceite final permanecem condicionados à autorização de integração, corte e deploy.

## 10. Documentação permanente a criar/atualizar após aprovação

- `AGENTS.md`: regras obrigatórias de diagnóstico, escopo, testes, idempotência, proteção de dados, commits e deploy.
- `README.md`: visão curta, setup e links canônicos.
- `ARCHITECTURE.md`: arquitetura real e fronteiras.
- `AUDITORIA.md`: este relatório, atualizado conforme os achados forem resolvidos.
- `CHANGELOG.md`: mudanças por release/commit.
- `REGRESSION_TESTS.md`: mapa problema → teste → evidência.
- `DEPLOY.md`: build, aprovação, backup, deploy, smoke test e rollback.

Os documentos atuais em `docs/` devem ser reconciliados; não devem ser simplesmente apagados ou duplicados.

## 11. Validações executadas

- `npm test`: 95/95 testes aprovados.
- `npm run test:syntax`: 189 arquivos aprovados.
- `npm run test:repository`: 249 arquivos rastreados, nenhum arquivo proibido.
- `npm audit`: 1 vulnerabilidade transitiva de severidade alta.
- `npm outdated`: atualizações encontradas; nenhuma aplicada.
- Grafo estático CommonJS: nenhum ciclo detectado; 9 módulos backend não alcançáveis pelo entrypoint.
- Comandos slash: 19 nomes, nenhuma duplicidade.
- GitHub: CI existente, nenhuma PR, `main` sem proteção.
- Discloud: status, runtime, hashes e banco consultados sem escrita.
- Produção web: `/health` 200 e cabeçalhos de segurança presentes.

## 12. Limites desta auditoria

- Não foi feito deploy, restart, commit, troca de branch ou alteração de dados.
- Não foi executado teste destrutivo nem restauração real sobre produção.
- Não foram corrigidos os 9 saldos negativos porque não há evidência de que todos sejam inválidos.
- O grafo de código morto é estático; uso manual ou dinâmico deve ser confirmado antes de remoção.
- Testes que passam no worktree não provam o estado híbrido atualmente em produção.

## 13. Decisão necessária antes da refatoração

A recomendação é aprovar primeiro apenas a Fase 0 e a Fase 1. A refatoração de domínio deve começar somente após existir uma linha de base versionada, reproduzível e recuperável.

## 14. Execução autorizada em 26/11/2026

A autorização cobre as Fases 0 e 1. O GitHub agora exige pull request e CI verde no `main`, inclusive para administradores. O candidato recupera a correção de missões removidas e o cliente Albion de killfeed e batalhas. A comparação preserva a retirada do anúncio antigo e as proteções locais de saque. A versão de produção ainda é a versão híbrida sob auditoria.

A comparação de 316 caminhos identificou 125 diferenças entre produção e arquivos locais, das quais 41 ficam em `src/`. A situação inclui testes antigos empacotados, arquivos de backup e alterações de comportamento. A decisão de integrar o candidato depende da revisão dos conflitos pendentes, inclusive permissões, retenção de backups e tarefas de inicialização. Consulte `DEPLOY.md` para ensaiar recuperação e validar o pacote de um commit.
# Evidências de continuidade de 27/11/2026

### Duplicidade no backup diário de saldos

- Gravidade média. O ensaio com Discord simulado produziu dois envios do mesmo CSV quando dois disparos coincidiram. O canal poderia receber cópias duplicadas, e o último envio sobrescreveria a referência à mensagem no histórico de backups.
- Em `src/index.js`, a rotina é chamada no startup e a cada hora. A proteção por grupo em `src/runtime/taskScheduler.js` cobre apenas ciclos do próprio grupo. Em `src/modules/csv/balanceBackup.service.js`, a reserva aceita um backup pendente para permitir retentativa e recuperação após reinício. Dois disparos no mesmo processo podiam obter a reserva antes do envio.
- O candidato impede um segundo envio concorrente para a mesma chave no processo e mantém a retentativa. `test/balanceBackup.test.js` reproduziu dois envios antes da alteração. O teste também verifica que um novo processo consulta o estado persistido e que uma falha de transporte permite retentativa.
- Risco residual. A proteção em memória não coordena duas réplicas, e uma queda após o Discord aceitar o envio mas antes do registro local ainda é ambígua. Confirmar topologia e definir tratamento de entrega entre processos antes de permitir múltiplas réplicas.

### Revisão de registros e runtime

- O entry point contém um registro de `clientReady` e um de `interactionCreate`. Os dois listeners de entrada de membro e os quatro de voz servem a ações distintas. A inspeção identificou sobreposição real entre bootstrap e agendamento no backup diário, com reprodução isolada acima.
- `package.json` e a dependência de voz exigem Node 22.12 ou posterior. A instalação atual da Discloud foi observada em Node 20.20.2. O candidato usa o seletor documentado `latest`. A versão que o provedor resolve para o aplicativo continua pendente de homologação no provedor.
- A auditoria do GitHub encontrou zero webhooks no repositório, zero deployments, zero environments e apenas o workflow de CI. A API de instalações negou o token da CLI com HTTP 403. O painel Discloud redirecionou para login. Resta verificar o vínculo do NOTAG e sua branch no painel autenticado.

## 15. Registro de problema: timeout ao pagar saque — 10/12/2026

- Evidência: captura enviada do canal financeiro mostra “O aplicativo não respondeu a tempo” junto aos controles de uma solicitação de saque.
- Commit de referência da linha de base local: `680d4ed7dc207490f2abbb91c0a457eb7e1ef12b`.
- Causa raiz: o handler de pagamento não confirmava a interação antes de chamar `finance.payWithdraw`; esse caminho fazia uma cópia SQLite síncrona (`VACUUM INTO`) antes de alterar saldo e ledger. O Discord expirava a interação antes de receber a resposta.
- Correção: confirmar a interação antes de processar o pagamento e responder ao final editando a confirmação. Se não for possível confirmar, o processamento não começa.
- Regressão na cópia local: `bot confirma saque antes de executar a transacao financeira` falhava na linha de base e passou após a correção, conferindo também débito único e rejeição de repetição. Windows/Node.js v22.22.3, SQLite temporário e Discord simulado. Nenhum deploy, restart ou pagamento de produção foi realizado.
- Situação na `main`: a correção foi integrada pelo PR #11 (`safeDeferReply` antes de `finance.payWithdraw` em `src/interactions/buttons.js`), que também retirou o backup do fluxo financeiro. A cobertura está em `test/incidentesFinanceiros.test.js` (“saque confirma antes do pagamento e retry não duplica débito com cota de backup cheia”). Ver “Pagamentos após atualização da política de backups” em `REGRESSION_TESTS.md`.
