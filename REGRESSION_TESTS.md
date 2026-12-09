# Testes de regressão

## Discord · Botão Teste

- Na base `0197378`, o painel de criação não apresenta **Teste**. `test/groupPreset.test.js` monta o painel com Discord simulado e verifica os dois botões e a permissão de criação.
- O teste envia os componentes reais do formulário, publica os sete tamanhos em SQLite temporário e confere ordem, IDs, horário UTC, imagem do grupo e deduplicação concorrente e persistente. Simula também a perda da resposta depois de o Discord aceitar o anúncio.
- A última de oito vagas de Fura Brumas é disputada por duas inscrições. O teste acompanha a ocupação no anúncio e confirma que uma troca recusada preserva a vaga de origem. Troca, saída antes do início e saída com sessão de voz aberta devolvem a vaga. A saída durante o evento preserva o tempo que o participante já acumulou.
- Em `2acb840`, a nova verificação de identidade falhou porque o grupo de 10 usava `T4_2H_HAMMER_CRYSTAL`. O teste corrigido valida exatamente um Tank **Martelo de uma mão** (`T4_MAIN_HAMMER`) nos grupos de 10, 11, 20 e 21, com emoji do item quando disponível e link para o ícone do catálogo no anúncio quando o emoji está ausente.
- No Discord de homologação, `dc8e3e7` enviou um ID de emoji indisponível e a API recusou o menu com `COMPONENT_INVALID_EMOJI`. O teste verifica emoji próprio por ID mesmo após renomeação, aliases do catálogo, remoção da referência indisponível e reenvio do menu sem emojis personalizados se a API os recusar.
- O formulário **Teste** aceita `HH:mm` em UTC para a próxima ocorrência ou dois ou três dígitos para minutos. O teste cobre hoje, amanhã, virada de ano, 15/120/999 minutos e entradas inválidas.
- Execute `node --test test/groupPreset.test.js`, `npm test`, `npm run test:syntax` e `npm run test:repository`. O teste dirigido passou em Windows, Node 22.22.3, com quatro cenários.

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
| Retenção sem remoção, três recentes e marcos protegidos, WAL confirmado, recuperação gzip, corrupção, concorrência, limite em bytes, ENOSPC, falha do compressor e ausência de cópias externas sem perda do arquivo nem escrita financeira parcial | `test/backupRetention.test.js` |
| Voz de convidado, horário com segundos e Looter na composição CTA | `test/reconciliation.test.js` |
| OAuth da tesouraria, salvamento de configurações e migração de regras | `test/webDashboard.test.js`, `test/eventSavedConfigurations.test.js` e `test/mandatoryRulesMigration.test.js` |
| Startup, SIGTERM real no Linux e chamada do handler por IPC no Windows, com Discord simulado | `test/linuxLifecycle.test.js` |
| Backup de startup recuperável com a alteração do ciclo anterior e integridade SQLite | `test/linuxLifecycle.test.js` |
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

## Emojis de arma da composição no Discord

Em `d6581e0`, o teste com os cinco emojis T8 do grupo de 5 reproduziu a exibição de ⚔️ para Incubus. A fixture de Discord começa com o cache vazio e disponibiliza os emojis ao consultar o servidor. A publicação e o seletor devem exibir o ID correto para cada uma das cinco armas. Validação em SQLite temporário com `npm test`, `npm run test:syntax` e `npm run test:repository`.

## Contagem regressiva e imagem opcional no botão Teste

Na candidata df49f50, dois testes de regressão falharam ao verificar o campo opcional e o horário relativo. A fixture em SQLite temporário agora publica o grupo de sete sem link e os demais com imagem, verificando os timestamps absoluto e relativo para o mesmo instante. Validação com npm test, npm run test:syntax e npm run test:repository.

## Gerenciar composições, ícones e contents ativos

Na homologação b938faf, o inicializador bloqueava as interações de cancelamento e o índice automático estava desativado. A migração 98 guarda modelos e preferências de ícone por servidor. O teste de integração usa SQLite temporário e o roteador Discord para duplicar um modelo, editar o nome, selecionar um emoji pela família da arma e publicar a variante. Verifica a prioridade do emoji, a preservação das inscrições e configurações já publicadas, a revisão concorrente, as permissões e a reutilização do índice ao inscrever e cancelar. Validação local com npm test (199 aprovados), npm run test:syntax e npm run test:repository.
