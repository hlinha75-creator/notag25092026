# Testes de regressão

## Auditoria de consistência do bot e painel — 31/12/2026

### Histórico de problemas

Base local `44e1a49` da main, após auditoria inicial em `a83dcb9`. A revisão de produção não foi consultada. Reprodução em Windows, Node 22.23.5, SQLite temporário e Discord simulado. Nenhum dado de produção foi alterado.

- 01. Formulários antigos podiam recalcular o split após aprovação. A gravação e a auditoria passam a integrar a transação do recálculo. A alteração de participantes exige revisão e a gravação inicial continua aceitando o fluxo de evento em andamento. Falha intermediária reverte minutos e valores.
- 02. O pedido podia mudar depois de exibido. O painel e os botões levam o valor exato para conferência na transação. Valor divergente ou ausente exige nova confirmação. Um botão antigo atualiza o aviso sem pagar. A recusa continua sem débito.
- 03 e 04. Discord indisponível podia deixar o pedido salvo ou pago apesar da resposta de erro. O aviso é tratado separadamente e a staff deve conferir o histórico antes de repetir. Não há reenvio automático. A repetição da baixa permanece bloqueada.
- 05 e 06. A consulta não carregava pausa e arma. Portal, bot e reserva usam o mesmo cálculo de estoque DPS. Pausados não ocupam vagas.
- 07. A conta secundária podia ocupar outra vaga pelo Discord. O registro em transação valida o grupo vinculado, inclusive para espectador, sem modificar inscrições históricas. A reserva de World Boss também verifica o grupo antes de alterar vagas.
- 08. A página de 50 registros limitava os totais e incluía split em revisão. Contagem e tempo usam todas as participações não espectadoras. Loot recebido soma créditos de evento no ledger, incluindo contas vinculadas. O painel conta estados de evento em revisão e aguardando pagamento.
- 09. Falhas de exclusão apagavam a referência do canal. Apenas sucesso ou canal inexistente autorizam a limpeza. Em erro transitório o próximo ciclo tenta novamente.
- 10. As respostas de eventos e saques perdiam fila e lista da guilda. O painel recebe os mesmos campos da leitura completa. Em falha de atualização após a operação, a interface mantém os dados anteriores e pede atualização.

### Evidência de regressão e desempenho

- `node --test test/auditConsistency.test.js` na cópia de `44e1a49` com o novo teste apresentou 13 falhas e 1 aprovação. O teste de avisos e retentativas caracteriza o comportamento preservado antes da extração. Na versão corrigida, 14/14. A amostra com 100 saldos adicionais usou 434 preparações SQL antes da otimização intermediária e 2 depois, sem cache de saldos.
- `node --test test/auditConsistency.test.js test/webDashboard.test.js test/notag.local.test.js` passou 55/55. A asserção HTTP do item 10 falhou antes da correção. Há cobertura de valor divergente, processo novo com a mesma fixture, falha parcial e repetição. Dois testes detectaram perda do retorno de listTransactions durante a refatoração. O retorno foi restaurado e a contagem de débitos passou a ser verificada.
- A auditoria npm apontou alertas em ws e semver. O lockfile passou a resolver ws 8.23.4 e semver 7.8.6. `npm ci --engine-strict`, `npm audit --omit=dev --audit-level=high` (zero vulnerabilidades) e `npm test` (275/275) aprovados.
- `npm run test:coverage` passou 275/275 com 61,63% das linhas, 74,00% das ramificações e 69,30% das funções. `npm run test:syntax` aprovou 272 arquivos, `npm run test:repository` aprovou 350 arquivos e `git diff --cached --check` não apontou problemas.
- Sem deploy, interação real no Discord ou validação de produção. Na próxima publicação autorizada, conferir o valor exato em um pedido de teste, a atualização do aviso antigo sem débito, a disponibilidade das armas e a permanência dos cadastros no painel.

## Emojis por reação e avisos do !quickevent

- Base local a3aad5b, Windows, Node 22.22.3. Antes, o cargo Staff abria a seleção e faltava o módulo de limpeza. O comando editava a contagem sem registrar a mensagem junto ao evento. A versão de produção depende de confirmação após publicação.
- Após a correção, `node --test test/emojiPanel.test.js test/quickNotice.test.js test/quickVoiceEvent.test.js` passou 12/12 com SQLite temporário e Discord simulado. Inclui perda de cargo, reação de terceiro, reenvio, vínculo persistido, recuperação no início, evento ativo, aviso sem vínculo, falha e repetição.
- Verificação local com `npm test` (261/261), `npm run test:syntax`, `npm run test:repository` e `git diff --check`. Após o envio, validar no Discord o seletor, a reação e o painel fixo. A recuperação inicial confere até 100 mensagens recentes.

## Painel privado de emojis e call do evento rápido

- Verificação local com `npm test` (260/260), `npm run test:syntax` (265 arquivos), `npm run test:repository` e `git diff --check`. A revisão da galeria no cliente Discord depende da publicação da versão com o painel.

- Na produção da main após o PR #31, o cartão rápido ainda imprimia o local de origem. A busca parcial por nome podia atribuir a besta de repetição à besta comum. Os ícones salvos na publicação tinham precedência sobre a revisão da staff.
- Na base, `node --test test/emojiPanel.test.js test/quickVoiceEvent.test.js` falhou nos três casos iniciais (vínculo ausente, besta incorreta, sala de origem). A simulação de timeout após envio também falhou antes da recuperação pelo histórico da mensagem. Com a correção, o painel recupera a publicação, rejeita canal público e usuário sem cargo, valida a revisão e conserva a escolha por ID ao renomear. Emoji apagado fica pendente. O teste da call confere a menção da sala criada pelo evento.
- Windows, Node 22.22.3, SQLite temporário e Discord simulado. Migração 102 aditiva. Em produção, verificar o snapshot anterior à migração e o espaço livre. Após o envio, conferir o painel no canal privado, escolher família e arma, comparar a referência e o emoji e testar a call no cartão.

## Evento rápido e tolerância de início

- Histórico de problemas na base e produção `150148f`. O aviso usava o texto de cada vaga como arma e apontava para a espera. A composição ainda orientava usar o menu antigo. A arma Incubus Mace não tinha o alias curto Incubus. O verificador de horários excluía eventos com prazo de lotação e não registrava a tolerância do caller.
- Antes das respectivas correções, `node --test --test-name-pattern 'publishes and starts once' test/quickVoiceEvent.test.js` falhou na mensagem e `node --test --test-name-pattern 'waiting events' test/quickVoiceEvent.test.js` encontrou zero avisos em vez de um. Agora `node --test test/quickVoiceEvent.test.js` passa nos oito casos. SQLite temporário e Discord simulado cobrem envio parcial, repetição, emoji Incubus, sala de destino, virada de dia UTC, recarga do serviço, falha de entrega, início durante a tolerância e auditoria única com loot zero sem revisão.
- Windows, Node 22.22.3, `npm ci --no-audit --no-fund`, `npm test` (257/257), `npm run test:syntax` (263 arquivos), `npm run test:repository` (341 arquivos) e `git diff --check` aprovados. O aviso fica persistido por evento, horário e caller. Falha de envio mantém o evento aguardando para nova tentativa. O encerramento usa o estado cancelado com motivo Não realizado e auditoria própria.

## Composição por função e botões de inscrição

- Base e produção no commit `5af8a24`. A captura do `!quickevent` mostrou uma linha repetida por vaga de arma livre. A publicação pela call e pelo site por vaga compartilhava a lista do Personalizado e substituía os quatro botões pelo seletor geral.
- Na base, `node --test --test-name-pattern 'web publishes fixed|any open slot|publishes and starts once' test/quickEvent.test.js test/quickVoiceEvent.test.js` falhou nos três cenários. Com a correção, as fixtures isoladas verificam o agrupamento, a barra de inscritos, o caller, os quatro emojis, as armas predefinidas e de escolha livre e os menus privados. O ensaio com vinte vagas divide campos longos e comprova que só um jogador ocupa a vaga disputada. A seleção antiga ainda é aceita pelo roteador.
- Windows, Node v22.22.3, SQLite temporário, Discord simulado. `node --test test/quickEvent.test.js test/quickVoiceEvent.test.js test/personalizedEvents.test.js test/pingContentIndex.test.js` aprovou 36/36. `npm test` aprovou 256/256. `npm run test:syntax`, `npm run test:repository` e `git diff --check` passaram. A disposição das colunas no Discord real depende da largura do cliente e precisa de conferência visual.

## Tier e emojis nas vagas do criador pelo site

- Produção verificada no commit `a014c5f`, Node v22.23.5. O print mostrou o tier repetido em cada vaga fixa. A origem era o rótulo criado no serviço do site. A renderização do evento por vaga também deixava de consultar os emojis do servidor ao mostrar uma arma escolhida.
- Na base `41b4716`, `node --test --test-name-pattern 'web publishes fixed' test/quickEvent.test.js` falhou porque as vagas continham `T4.2`. Na correção, a fixture mantém o tier nos requisitos, verifica emoji por nome e apelido, omite emojis ambíguos, atualiza a arma escolhida na inscrição e exibe rótulo antigo sem o tier quando a publicação é atualizada. O teste mantém a cobertura da publicação recuperada após timeout.
- Windows, Node v22.22.3, SQLite temporário e Discord simulado. `node --test test/quickEvent.test.js test/quickVoiceEvent.test.js test/personalizedEvents.test.js` aprovou 34/34. `npm test` aprovou 255/255. `npm run test:syntax`, `npm run test:repository` e `git diff --check` passaram.

## `!quickevent` pela call de voz

- Base e produção verificada via `/health`: `a014c5f`, Node v22.23.5 no runtime. O comando não existia no dispatcher nem no roteador. Na versão anterior, `node --test --test-name-pattern 'registers the message' test/quickVoiceEvent.test.js` falhou por ausência do registro.
- O teste em SQLite temporário e Discord simulado cobre grupos de dez e vinte vagas, escolha de 14 pelo caller, rejeição de escolha externa à call, conferência após os cinco segundos com relógio injetado, saída do caller e repetição do comando. A integração usa os serviços de publicação e voz, simula o timeout depois de o Discord aceitar a mensagem e confirma uma publicação, uma sala e sessões apenas de quem foi movido.
- A seleção e a contagem ficam em memória até a publicação. Após reinício anterior à criação, o caller usa o comando de novo. Uma seleção antiga expira e uma mensagem já registrada para criação não dispara um segundo lançamento. A publicação persistida usa a recuperação existente.
- Windows e Node v22.22.3: testes de integração `node --test test/quickVoiceEvent.test.js test/messageDispatcher.test.js` 8/8. `npm test` 255/255. `npm run test:syntax`, `npm run test:repository` e `git diff --check` aprovados.

## Arma opcional em toda vaga livre (18/12/2026)

- A captura de Lucas mostrou “Escolha a arma de Tank 2” na produção. O `/health` confirmou o commit `c60359c`. A mesma exigência aparecia na validação do navegador e da API para Tank, Healer e Suporte.
- `node --test --test-name-pattern 'any open slot' test/quickEvent.test.js` reproduziu a falha na base com “Escolha uma arma válida para tank 1.” Após a correção, publica as quatro funções sem arma fixa e confirma a inscrição pelo seletor do Discord simulado. A fixture também verifica a exigência de arma para membro inicial e o comportamento do modo predefinido.
- Windows, Node v22.22.3, SQLite temporário e Discord simulado. `npm test` aprovou 248/248. `npm run test:syntax`, `npm run test:repository` e `git diff --check` passaram.

## Criador de eventos em uma página e saída rápida (18/12/2026)

- Base inspecionada: `0be3995` (`origin/main`). O formulário de `/pingcontent` escondia três das quatro seções e aplicava uma única regra de armas aos DPS. Um cenário de validação com uma vaga DPS de Badon e política por vaga falhou nessa base com “Escolha uma regra válida para as armas de DPS.” Na revisão de eventos visuais do Discord, a barra de ações oferecia publicar, trocar fórum e cancelar.
- `test/quickEvent.test.js` usa SQLite temporário e Discord simulado. Cobre edição e confirmação de descarte do rascunho, publicação com composição 2/7, vaga com arma fixa ou de escolha, fechamento em 7/7, reabertura, confirmação recuperada depois de timeout e repetição sem duplicar. Testa o encerramento por prazo em outro processo Node reabrindo o mesmo SQLite sintético.
- Windows, Node v22.22.3. `npm test` aprovou 247/247. `npm run test:syntax`, `npm run test:repository` e `git diff --check` passaram. No Playwright com servidor HTTP sintético, título, tipo de saída, prazo e membro inicial continuaram preenchidos após recarregar. A prévia e o contador ficaram visíveis em viewport de 390 × 844.
- A migração aditiva 101 persiste o prazo, o motivo do fechamento e a atualização pendente no Discord. Reabrir transfere o controle das inscrições para o caller. A saída automática registra o aviso na publicação e fecha as vagas. A sala de voz continua sob controle do botão Iniciar.

## Painel Personalizado completo — 17/12/2026

- Diagnóstico iniciado no commit `a83dcb9dad4a737a2e0591d7888c1c5043491350`, branch `codex/personalizado-completo`. A implementação anterior salvava somente `emoji_id`, descartava emoji e imagem mutuamente e aceitava qualquer URL HTTPS sem validar o conteúdo. O teste anterior aprovava `https://example.invalid/build.png` e verificava apenas o nome `Incubus`, portanto não detectava a publicação sem emoji nem a imagem recusada pelo Discord.
- A migração aditiva 100 mantém migrações aplicadas imutáveis, converte templates antigos em leitura compatível como DPS e adiciona `emoji_name`, revisão otimista e rascunhos persistentes por quatro horas.
- `test/personalizedEvents.test.js` usa somente SQLite temporário, Discord simulado e respostas HTTP sintéticas. Cobre funções por vaga, emoji por ID e nome parecido, ambiguidade, imagem direta e `og:image`, bloqueio de rede privada, catálogo e templates, revisão concorrente, dependências, compatibilidade antiga, expiração/reabertura do rascunho, resposta perdida após envio e repetição sem duplicar.
- Durante o teste de falha parcial, a resposta perdida depois do envio revelou que `build_image_url` permanecia em `attachment://...`. A finalização agora recupera o anexo já aceito e grava a URL efetiva do CDN antes de concluir a publicação.
- Windows, Node v22.22.3: `node --test test/personalizedEvents.test.js test/phase4Contracts.test.js` aprovou 10/10; `npm test` aprovou 244/244; `npm run test:syntax` aprovou 260 arquivos rastreados antes da inclusão do novo serviço de imagem, que também passou em `node --check`. As checagens finais de sintaxe e repositório devem ser repetidas no commit candidato.

## Índice de contents ativos — 15/12/2026

- Estado diagnosticado no commit `3bee5ce541c8ff9f5a91cf7a19d6784b8f0e0752`, branch `codex/personalizado-agenda`, com árvore inicialmente limpa. A constante `pingContentAutoIndexEnabled = false`, presente desde o commit raiz `d285a06`, fazia todas as sincronizações retornarem antes de consultar os eventos.
- Falha anterior: `node --test test/pingContentIndex.test.js` com Node v22.22.3 e SQLite temporário falhou em `0 !== 1`, pois a prévia não enviou nem editou a mensagem apesar de haver evento `created` publicado no canal.
- A fixture usa somente SQLite temporário e Discord simulado. Ela cobre duas sincronizações concorrentes sem duplicação, vínculo persistido reutilizado após reinicialização lógica, falha parcial de edição seguida de retentativa e exclusão manual da publicação. `test/personalizedEvents.test.js` confirma o fluxo real de publicação e a presença do evento no índice.
- A correção remove o bloqueio global, serializa as atualizações, reconcilia o índice no startup e o atualiza após `messageDelete`. Nenhum banco, canal, credencial ou processo de produção foi acessado.
- Windows com Node v22.22.3: `npm test` e `npm run test:coverage` aprovaram 241/241 testes; cobertura global de 58,26% de linhas, 72,85% de branches e 65,67% de funções. `npm run test:syntax` aprovou 259 arquivos JavaScript; `npm run test:repository` aprovou 337 arquivos rastreados; `npm audit --omit=dev --audit-level=high` encontrou 0 vulnerabilidades; `git diff --check` passou.

## Eventos personalizados e Agenda

- Base anterior `eb7d885`: o painel publicava apenas o botão `panel:create_event` para abrir os modelos e o esquema terminava na migração 98. O catálogo por servidor, o seletor de vagas personalizadas e a publicação resumida na Agenda ainda não existiam.
- `node --test test/personalizedEvents.test.js test/phase4Contracts.test.js` usa Discord simulado e SQLite temporário. Cobre a atualização idempotente do painel, seleção repetida da mesma arma, inscrição e recusa de vaga ocupada, publicação única em `ping-content`, inclusão de evento de outro fluxo, retirada de evento cancelado e recuperação da Agenda após uma resposta perdida.
- Windows com Node 22.22.3: `npm test` aprovou 241 testes e `npm run test:syntax` aprovou 259 arquivos. A migração 99 é aditiva. O ZIP da base anterior é uma reversão de código e o SQLite recente deve ser preservado.

## Backup total sem estouro de memória — 14/12/2026

- Evidência de produção no commit `f015475fd38cb19a383512ae56a6beca1abdd70a`: o runtime iniciou com Node v22.23.5 e caiu 92 segundos depois com `Ineffective mark-compacts near heap limit`, heap de 246,7 MB e limite de aproximadamente 259 MB. O app `notag` terminou com código 1; o SQLite não foi alterado durante o diagnóstico.
- Causa raiz: `/bktotal` carregava o snapshot inteiro, todas as tabelas, os CSVs, os relatórios HTML, os dados comprimidos e o ZIP final simultaneamente em memória. Históricos extensos de um único membro também eram materializados por inteiro para gerar sua página HTML.
- Correção: tabelas e HTMLs passam a ser escritos incrementalmente em arquivos temporários; o ZIP é comprimido sequencialmente para disco; a resposta HTTP transmite o arquivo e remove o diretório temporário após conclusão, desconexão ou falha. A reconciliação financeira percorre o ledger por iterador e mantém apenas um resumo por conta.
- Falha anterior: a fixture isolada `test/fixtures/totalBackupLarge.fixture.js`, executada com `--max-old-space-size=64`, encerrava a implementação de `f015475` com `JavaScript heap out of memory` ao exportar histórico vinculado a um membro.
- Aprovação corrigida: `node --test test/totalBackup.test.js` gera e valida um SQLite sintético de 246.374.400 bytes sob heap de 64 MB, preserva SQLite/CSV/HTML/manifesto/hashes, cobre falha parcial e confirma o download autenticado sem cache.
- Windows com Node v22.22.3: `npm test` aprovou 239/239 testes; `npm run test:syntax` aprovou 255 arquivos; `npm run test:repository` aprovou 333 arquivos rastreados; `npm audit --omit=dev --audit-level=high` encontrou 0 vulnerabilidades; `git diff --check` passou. O teste HTTP repete a geração e confirma a remoção dos diretórios temporários.
- `node scripts/packageDiscloud.js` e `node scripts/verifyArtifact.js` aprovaram localmente as variantes `release` e `homologation`, com identidade do commit e manifesto conferidas.
- Nenhum restart, deploy, restauração ou acesso ao SQLite de produção foi realizado durante a correção.

## Confirmação de leitura do aviso

- Em `dc44be9`, a confirmação esperava pela edição pública do aviso para responder no Discord. A regressão reproduz essa dependência e simula a recusa da edição.
- `node --test test/guildTaxNotice.test.js` verifica a confirmação privada antes da atualização do contador e a ausência de segunda gravação ao clicar novamente. A suíte completa, a sintaxe e a verificação do repositório passaram no Windows com Node 22.22.3.

## Comando `!cta`

- O fluxo publicado no canal de World Boss usa rascunho e serviços de evento existentes; os testes cobrem validação dos 20 slots, horário, imagem geral, publicação e repetição após falha parcial.
- Durante a implementação da migração 98, `npm test` detectou 2 falhas em 232 testes nas expectativas das migrações `mandatoryRulesMigration` e `phase4Contracts`. As fixtures/contratos foram atualizados para incluir a nova migração, sem alterar a sequência histórica; após a correção, `npm test` aprovou 232/232.
- Windows com Node 22.22.3: `npm test` aprovou 232/232; `npm run test:syntax` aprovou 251 arquivos; `npm run test:repository` aprovou 327 arquivos rastreados; `npm audit --omit=dev --audit-level=high` encontrou 0 vulnerabilidades; `git diff --check` passou.

## Discord · Loot e requisitos de CTA

- A montagem do modal omitira o campo de estoque de armas em `free`, `role_free`, `weapon_declared` e com zero DPS. O envio só dispensava a leitura em `free`. As duas condições já estavam no commit raiz `d285a06` (13/11/2026) e aparecem em `6ca31c7` e `0197378`.
- `test/ctaDetailsModal.test.js` monta os modais pelos handlers do Discord e envia somente os campos realmente montados, usando `ModalSubmitFields`. Os 24 cenários cobrem as sete políticas, zero DPS, CTA novo, repetição de evento e modelo salvo. O teste confirma os requisitos e a passagem à composição. A planilha e o catálogo externo usam fixtures.
- Em Windows com Node 22.22.3 e Discord.js 14.27.0, `node --test test/ctaDetailsModal.test.js` reproduziu nove falhas no código original e aprovou 24 cenários com a correção. `npm test` aprovou 216 testes. `npm run test:syntax` e `npm run test:repository` passaram.
- A revisão dirigida comparou os campos dos modais de eventos comuns, Raid Avalon, Raid Dragão e World Boss com seus handlers, além do envio do criador visual do site. O site trata o estoque como opcional e normaliza a lista conforme a política e a contagem.

## Backups automáticos em produção

- `test/linuxLifecycle.test.js` verifica o snapshot recuperável anterior às migrações, a preservação de dados em um reinício normal e a ausência de novos snapshots nesse reinício.
- `test/backupRetention.test.js` simula cota cheia, falha de compressão e disco sem espaço. O snapshot pendente bloqueia a migração com segurança. Com o esquema atualizado e a cota cheia, lançamentos em lote, saques e pedidos de pagamento são confirmados uma vez, com os arquivos anteriores intactos.
- `test/balanceBackup.test.js` comprova a janela de 24 horas, o reenvio depois de falha, a deduplicação entre processos e a preservação do histórico de CSVs por evento.
- `test/ownerBackup.test.js` confirma pagamentos pelo painel e pelo botão do Discord sem enviar CSV do evento, além de verificar a exportação manual por DM.
- No commit `9272f59`, os novos ensaios detectaram duas falhas: o lote financeiro era bloqueado pela cota e o primeiro boot criava dois snapshots.
- Windows com Node 22.22.3: `npm test` com 198 testes aprovados, incluindo `node --test test/ownerBackup.test.js` após a inclusão dos dois pontos de entrada. `npm run test:syntax` e `npm run test:repository` aprovados.

## Backup manual e pagamento de eventos

- `node --test test/ownerBackup.test.js` usa SQLite temporário e Discord simulado. Na base anterior, o comando não existia e os testes financeiros falhavam com `BACKUP_BUDGET_EXCEEDED`.
- O primeiro teste confere saldos, lançamentos, eventos e participantes em CSV/HTML, inclusive saldo zero e contas vinculadas. Valida a ausência de publicação em canal, recusa para outro ID, reconstituição do SQLite entregue em partes, SHA-256, integridade e nova solicitação após falha de DM.
- Os demais testes simulam o orçamento cheio, conferem a aprovação com crédito na conta principal vinculada e verificam que uma segunda aprovação ou tentativa com estado reaberto não acrescenta lançamento.
- Windows com Node 22.22.3: `npm ci --engine-strict`, 197 testes da suíte, verificação de sintaxe e higiene do repositório aprovados.

## Aviso de CTA e arrecadação

- `test/eventTaxCommand.test.js` verifica a janela de 168 horas, a exclusão de eventos pendentes, antigos ou futuros, e o total sem arredondamento.
- `test/guildTaxNotice.test.js` usa SQLite isolado e Discord simulado para verificar autorização, publicação única, confirmação de leitura, persistência após recarregar o módulo, substituição do lembrete e pausa.
- Em Windows com Node 22.22.3, `npm ci --engine-strict` e `npm test` concluíram com 194 testes aprovados.

## Eventos V2 · Incremento 4

- `test/quickEvent.test.js` usa relógio simulado para gerar várias datas UTC, persistir rascunhos entre processos, evitar sobreposição e validar a edição concorrente pelo Discord e pelo site.
- Dois trabalhadores disputam a mesma reserva. O teste simula falha antes do envio, perda da resposta após envio, recuperação sem reenviar e suspensão enquanto uma publicação ainda está sendo preparada.
- A edição individual aguarda nova confirmação sem pausar as outras datas. Revisar ou suspender uma série preserva o evento concluído e o ledger financeiro do cenário.

| Comportamento | Evidência automatizada |
|---|---|
| Saque duplicado e saldo insuficiente | `test/notag.local.test.js` e `test/webDashboard.test.js` |
| Missão apagada no Discord e ID substituído | `test/missions.test.js` |
| Conteúdo aposentado e gatilho de voz duplicado | `test/retiredContent.test.js` e `test/temporaryVoice.test.js` |
| Cache e descritores do processo | `test/discordClientOptions.test.js` e `test/resourceMonitor.test.js` |
| HTTP 429, fila Albion e recuperação do ranking | `test/albionApi.test.js` e `test/notag.local.test.js` |
| Artefato alterado e Node incompatível | `test/releaseGuardrails.test.js` |
| Identidade de proprietário, rollback e rotinas de startup | `test/reconciliation.test.js` |
| Pagamentos de saque e evento confirmam a interação antes da transação. Cota de backup cheia não bloqueia o crédito/débito; repetição não cria lançamento duplicado. | `test/incidentesFinanceiros.test.js` e `test/backupRetention.test.js` |
| Retenção sem remoção, snapshots protegidos, WAL confirmado, recuperação gzip, corrupção, concorrência, limite em bytes, ENOSPC, falha do compressor e snapshots pré-migração sem perda de arquivo nem escrita financeira parcial | `test/backupRetention.test.js` |
| Voz de convidado, horário com segundos e Looter na composição CTA | `test/reconciliation.test.js` |
| OAuth da tesouraria, salvamento de configurações e migração de regras | `test/webDashboard.test.js`, `test/eventSavedConfigurations.test.js` e `test/mandatoryRulesMigration.test.js` |
| Startup, SIGTERM real no Linux e chamada do handler por IPC no Windows, com Discord simulado | `test/linuxLifecycle.test.js` |
| Snapshot pré-migração recuperável, com integridade SQLite e persistência após reinício | `test/linuxLifecycle.test.js` |
| Backup diário simultâneo, retry e deduplicação após reabrir o SQLite em outro processo | `test/balanceBackup.test.js` |
| Caminho de SQLite preservado com o aplicativo empacotado em subdiretório | `test/databasePath.test.js` |
| ZIP Discloud, manifesto, bootstrap e instalação estrita no runtime fixado | Job `Verificar pacote Discloud` |
| Atomicidade de saldo e ledger, recuperação após SQLITE_BUSY, chave única entre processos e transição de status | `test/financeIntegrity.test.js` |
| Confirmação única de doação, CSV desatualizado, negativo confirmado e devolução de evento com falha de auditoria | `test/financeIntegrity.test.js` |
| Reconciliação identifica divergência materializada sem classificar negativo histórico como erro aritmético | `test/financeReconciliation.test.js` |
| Reprocessamento de recompensa da defesa após vínculo de conta preserva um único crédito | `test/financeIntegrity.test.js` |
| Bootstrap e timer compartilham bloqueio por job, outros jobs continuam e falha libera retentativa | `test/taskScheduler.test.js` e `test/reconciliation.test.js` |
| Uma mensagem chega aos seis handlers na ordem original, mesmo que um deles rejeite | `test/messageDispatcher.test.js` |
| Entrada de membro, voz e bloqueio compartilhado mantêm ordem e efeitos | `test/discordListeners.test.js` |
| Saque do portal, republicação, HTTP, parsing e aplicação ordenada de migrações | `test/phase4Contracts.test.js` |
| Catálogo diverge quando o registro de comandos ou os grupos de permissões mudam | `test/commandCatalog.test.js` |
| Limpeza da temporada 33 preserva mensagens de outras temporadas, autoria e referências ambíguas após duas execuções | `test/retiredContent.test.js` |
| Ranking distingue arquivo ausente, inválido e histórico válido. O CI abre o ranking de cada variante empacotada | `test/seasonRanking.test.js` e job de pacote Discloud |
| Prévia abandonada expira e varredura devolve coleções e entradas ao baseline | `test/expiringStore.test.js` |

Execute `npm ci --engine-strict`, `npm test` e `npm run test:coverage` com Node 22. O CI também verifica sintaxe, arquivos rastreados e dependências. Testes usam bancos temporários.

Em 27/11/2026, o teste de backup diário demonstrou dois envios de CSV antes da correção. O cenário usa Discord simulado e SQLite temporário e verifica um único envio após a correção. A falha de transporte preserva a causa no log e permite nova tentativa com a mesma chave.

## Pós-publicação de 02/12/2026

- `test/balanceBackup.test.js` simula São Paulo e a fronteira de 24 horas de um `CURRENT_TIMESTAMP` UTC, com envio único em SQLite sintético.
- `test/albionApi.test.js` simula HTTP 429 com e sem `Retry-After`, concorrência entre os clientes reais de PvE e killfeed e recuperação após desaceleração compartilhada. A fila continua protegida quando um chamador esgota suas tentativas.
- `test/notag.local.test.js` comprova reutilização temporária do ID, consulta de fama fresca a cada rodada e nova pesquisa se o personagem mudou de nome.
- A auditoria do CI reproduziu o aviso GHSA-37g9-w4hg-h9qr com ws 8.21.0. Para verificar a correção, use npm ci --engine-strict, npm ls ws --all e npm audit --omit=dev --audit-level=high. O lockfile resolve ws 8.23.1 tanto para o Gateway quanto para a voz do Discord.

## Eventos V2 · Incremento 1

- `node --test test/quickEvent.test.js` usa o roteador de interações, builders do Discord, relógio simulado e SQLite temporário. Cobre último evento compatível por autor e tipo, modelos salvos, fluxo avançado e tipos especiais, permissão e servidor, prévia, virada de ano em UTC, horários inválidos e prévias substituídas.
- O transporte simulado perde a resposta e volta a exibir a mensagem após descartar a memória do assistente. O teste comprova um único envio, registro e log de criação, com retomada pelo SQLite. Outro cenário força duas confirmações concorrentes antes que o Discord responda.
- No fluxo anterior, o assistente impedia repetição apenas no armazenamento em memória. O serviço de publicação inseria a linha antes do envio e uma nova chamada com os mesmos dados podia inserir outra linha. A migração 94 grava o vínculo do rascunho com o evento na mesma transação da composição. O fluxo mantém essa chave em caso de falha e usa o nonce do Discord para as retentativas do transporte.
- Uma confirmação sem resposta pode permanecer em verificação quando a mensagem está ausente ou fora das 100 mais recentes do canal. Confirme seu estado no canal antes de começar outro rascunho para a mesma ocorrência.

## Eventos V2 · Incremento 2

- O roteiro em `test/quickEvent.test.js` abre o painel pelo roteador real com relógio simulado. Confere a prévia no primeiro clique, os atalhos de hoje e amanhã, a troca de favorito, a confirmação antiga e o acesso ao fluxo completo.
- Duas aberturas do painel e a seleção do mesmo favorito pelo fluxo manual emitem a mesma chave de ocorrência para o mesmo usuário, servidor, modelo e horário UTC. O teste verifica um envio, um cargo, um evento e um log de auditoria.
- O modelo é salvo, editado e duplicado usando a mesma tabela no Discord e no site. Um teste HTTP verifica propriedade, CSRF, rejeição de hora inválida, colisão de nome e retirada do favorito sem publicar a prévia aberta anteriormente.
- A migração 95 acrescenta uma coluna opcional. A migração 94 permanece intacta. O painel usa até três favoritos compatíveis. A seleção automática prefere o mais recentemente atualizado e usa amanhã se o horário de hoje já passou.

## Eventos V2 · Incremento 3

- `test/quickEvent.test.js` cruza o servidor HTTP local com o roteador Discord simulado. Cobre edição com conflito nos dois sentidos, permissões revogadas, campos fora dos limites, revisão expirada e a mesma ocorrência confirmada pelos dois canais.
- Publicar pelo site atualiza o mesmo evento no Discord. A edição de informações pelo Discord atualiza o registro lido pelo site. As vagas do rascunho podem ser ajustadas no site. A composição visual publicada continua fixa para preservar inscrições e armas.
- A proteção de edição usa revisões no SQLite, com checagem antes da escrita. Salvar um novo modelo com nome já existente abre a opção de mudar o nome no Discord e retorna conflito no site. A reserva e a recuperação da publicação continuam na migração 94.
- Playwright em Edge, com demonstração sintética, verifica prévia automática, fuso, atalhos e larguras de 320, 390, 768 e 1440 px. Em celular, a prévia vem antes dos campos e o botão principal tem 44 px de altura.

## Pagamentos após atualização da política de backups

- Na integração do PR #11 com a `main`, o primeiro teste completo reprovou 7 de 227 testes: o pagamento de saque ainda chamava `backupDatabase`, removida do fluxo financeiro na política atual. O caminho também tornava a transação dependente da capacidade de snapshots.
- A chamada obsoleta foi removida. Os testes isolados usam SQLite temporário e simulam cota de backup de 100 bytes; confirmam ACK antes do pagamento/crédito, sucesso sob cota cheia e ausência de segundo lançamento ao repetir a interação. O teste web confirma o pagamento do painel.
- Windows com Node 22.22.3: `node --test test/incidentesFinanceiros.test.js test/backupRetention.test.js` aprovou 8 testes; `npm test` aprovou 227/227; `npm run test:syntax` aprovou 249 arquivos; `npm run test:repository` aprovou 327 arquivos rastreados; `npm audit --omit=dev --audit-level=high` encontrou 0 vulnerabilidades; `git diff --check` passou.

## Assistente de composição CTA — 11/12/2026

Windows, Node.js v22.22.3, SQLite temporário criado pelas migrações e Discord simulado.

- Linha de base: no commit `680d4ed7dc207490f2abbb91c0a457eb7e1ef12b`, `node --test test/ctaCommand.test.js` falhou porque `src/commands/cta.js` não existia.
- Após a correção, testes focados cobrem parser dos 20 slots, emojis Unicode e personalizados, vagas faltantes/repetidas, horário futuro e duração relativa.
- A integração verifica publicação em `1526954695938019490`, cópia e persistência da imagem ao atualizar a mensagem, e cancelamento/retentativa segura quando o anexo falha.
- Fixture SQLite temporária e Discord simulado; nenhum banco ou canal real foi alterado.

## Backup total para migração — 14/12/2026

Windows, Node.js v22.22.3, SQLite temporário criado pelas migrações e Discord simulado. A linha de base foi `f9bdd58b`, então atual em `origin/main`.

- Evidência anterior: `src/web/server.js` não continha `/bktotal`; o backup privado existente entregava quatro relatórios e o SQLite apenas por DM, sem pacote web de todas as tabelas ou HTML por membro.
- `node --test test/totalBackup.test.js`: 5 testes passaram. A fixture exporta 5.001 lançamentos sem truncamento e valida ZIP, SQLite com `integrity_check`/`foreign_key_check`, todas as tabelas em CSV, HTML por membro, manifesto, SHA-256, reconciliação, neutralização de fórmulas, CSRF, `no-store` e acesso exclusivo do dono.
- O ensaio de falha parcial confirma a remoção do diretório temporário. A repetição gera outro pacote sem alterar saldo ou ledger. Não há estado pendente a recuperar após reinício.
- A primeira execução no worktree limpo falhou antes dos testes porque `node_modules` ainda não existia (`better-sqlite3` ausente). `npm ci --engine-strict` instalou o lockfile com Node v22.22.3 e encontrou 0 vulnerabilidades.
- `npm test`: 238 testes passaram.
- `npm run test:coverage`: passou; `totalBackup.service.js` ficou com 98,60% de linhas e `zip.js` com 100%.
- `npm run test:syntax`: 254 arquivos JavaScript passaram.
- `npm run test:repository`: 332 arquivos rastreados, nenhum arquivo proibido.
- `npm audit --omit=dev --audit-level=high`: 0 vulnerabilidades.
- `git diff --check`: passou.
- Nenhum banco, login, pagamento ou app de produção foi acessado. Merge, deploy, restart e geração com dados reais permanecem fora desta autorização.
