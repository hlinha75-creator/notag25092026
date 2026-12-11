# Regras para o NOTAG 2

Base documental de 10/12/2026. Fontes locais: [MEMORY.md](MEMORY.md), [AUDITORIA.md](AUDITORIA.md), [REGRESSION_TESTS.md](REGRESSION_TESTS.md) e [docs/](docs/). O catálogo registra o que essas fontes descrevem. A auditoria é histórica e não certifica a versão em produção.

## 1. Regras de negócio e testes

**Como ler a cobertura.** “Registrado” remete a um teste ou cenário que a fonte diz já cobrir. “Cobertura ampla” indica um fluxo testado, com o caso específico ainda sem comprovação nas fontes. “A confirmar” indica cenário proposto ou sem teste identificado. A seção 3.4 da auditoria descreve cenários sem indicar arquivos ou nomes individuais.

| Regra | Teste e evidência documental |
| --- | --- |
| Criar eventos simultâneos independentes. O evento comum aceita formulário vazio com os padrões FastContent, “Pergunte na Call”, horário Albion +10 min e vagas 1/1/1/17. | **Cobertura ampla:** fluxo local de evento, auditoria §3.4. Confirmar padrões e isolamento. |
| No evento comum, a última vaga DPS é do Looter. No Avalon, a vaga de arma é exclusiva e trocar de vaga libera a anterior. O personalizado preserva arma, build ou observação por vaga. | **A confirmar:** ocupação simultânea, troca de vaga, Looter e persistência do assistente. |
| O criador inicia, finaliza ou cancela o próprio evento. Staff, ADM ou dono que age no evento alheio passa pela confirmação prevista. | **Cobertura ampla:** fluxo local de evento, auditoria §3.4. Confirmar matriz de permissões. |
| Evento usa horário Albion/UTC. Avisos alcançam os inscritos elegíveis, sem incluir espectadores. O aviso de um minuto não inicia o evento automaticamente. | **A confirmar:** fronteiras de horário, audiência do aviso e limpeza dos recursos ao mudar de estado. |
| Em andamento, “Quero participar” mantém a função existente ou ocupa a primeira vaga livre. Evento lotado oferece “Assistir”, sem fila. | **Cobertura ampla:** fluxo local de evento e voz, auditoria §3.4. Confirmar lotação e reinscrição. |
| Contar voz na sala do evento apenas entre início e fim. Entrada tardia ou saída antecipada recebe proporcionalmente ao tempo elegível. Espectador recebe zero tempo. | **Cobertura ampla:** fluxo local de voz e split, auditoria §3.4. Confirmar limites e espectador. |
| Sair da sala ou pausar encerra o intervalo. Retornar soma novo intervalo. Sobreposições são mescladas e recortadas à duração do evento. | **Cobertura ampla:** evento/voz, auditoria §3.4. Confirmar pausa, reconexão e sobreposição com tempos exatos. |
| Iniciar cria a sala e tenta mover inscritos já em voz. Finalizar encerra sessões, move os presentes para espera, remove recursos temporários e abre revisão. Cancelar limpa recursos e registra o motivo. | **Cobertura ampla:** evento/voz/split, auditoria §3.4. Confirmar falhas parciais na limpeza. |
| A voz temporária mantém um único gatilho funcional e respeita controle de acesso. Limpeza repetida conserva o gatilho válido. | **Registrado:** deduplicação do gatilho, auditoria §3.4. Reinícios repetidos são cenário de aceite na §6, item 8. |
| Calcular o líquido com loot total, sacos de prata, reparo e taxa. Dividir loot de evento por participação e depósito rápido igualmente entre os selecionados. Bloquear depósito sem participantes. | **Cobertura ampla:** split e depósito, auditoria §3.4. Confirmar base da taxa, arredondamento e depósito vazio. |
| Antes do financeiro, gestor autorizado revisa participantes, funções e tempos, recalcula o split e registra autor, motivo e antes/depois. A revisão fica restrita aos participantes e responsáveis autorizados. | **Cobertura ampla:** split e aprovação, auditoria §3.4. Confirmar edição, auditoria e acesso ao canal. |
| O envio final publica o resumo e encaminha à tesouraria. “Recusar e devolver” reabre a revisão. Aprovar credita os elegíveis de uma vez e o canal de revisão é limpo após 14 h. | **Cobertura ampla:** split, aprovação e ledger, auditoria §3.4. Confirmar devolução, reorganização do canal e limpeza. |
| Cada 30 minutos elegíveis gera um ponto de carreira na classe e outro na arma/função, quando aplicável. A aprovação repetida não pode replicar essa pontuação. | **A confirmar:** pontos na aprovação, frações de 30 minutos e reprocessamento. |
| Prata é armazenada em inteiros. Atualizar saldo e ledger na mesma transação e registrar a auditoria aplicável. A DM comunica o resultado após a gravação, sem repetir o lançamento se falhar. | **Cobertura ampla:** ledger, saque e depósito, auditoria §3.4. Rollback e reconciliação são cenários de aceite na §6, itens 3 e 5. |
| Pagamentos de evento e pedidos de pagamento exigem aprovação autorizada. Se um crédito do lote falhar, reverter o lote. Repetição, concorrência e timeout exigem conciliar o ledger antes de reaplicar. | **Cobertura ampla:** aprovação e ledger, auditoria §3.4. Idempotência do pagamento e rollback são cenários de aceite na §6, itens 2–3. |
| Saque aceita somente dígitos e exige confirmação do membro. Aprovar ou recusar não debita. Pagar debita uma única vez e recusar encerra os botões e registra a decisão. | **Registrado:** fluxo de saque e bloqueio de saque duplicado, auditoria §3.4. Confirmar casos de entrada e os estágios de débito. |
| **Saque acima do saldo, decisão de produto pendente.** A auditoria descreve bloqueio no código auditado. O MEMORY prevê saque acima do saldo com aviso à staff. A retirada administrativa negativa tem confirmação explícita, motivo e auditoria. | **Registrado:** bloqueio de saque acima do saldo, auditoria §3.4. Confirmar a política antes de trocar a regra e testar pedido, pagamento e exceção administrativa separadamente. |
| Contas vinculadas usam a principal para saldo, saque, pagamentos e ledger. Histórico de voz/evento conserva o ID efetivo e agrega as contas no perfil e no ranking. | **A confirmar:** vinculação, histórico e exportação sem segunda linha de saldo. |
| Importação de saldos mostra prévia e exige confirmação. Registra a diferença no ledger. Exportação automática não altera saldo e usa trava persistida por pagamento ou ciclo diário. | **Cobertura ampla:** ledger, auditoria §3.4. Confirmar importação por diferença, cancelamento e deduplicação do backup. |
| No startup, tratar eventos interrompidos e sessões de voz abertas, encaminhando à revisão quando necessário. Repetir o startup deve conservar o estado e evitar canais, avisos ou lançamentos duplicados. | **A confirmar:** evento interrompido, falha antes/depois de criar revisão e segundo restart. docs/OPERACAO.md descreve o startup. Auditoria §6, itens 6–10, define cenários relacionados. |
| Cada job precisa evitar execução sobreposta por identidade. Estado temporário tem prazo de expiração e fluxos que precisam sobreviver ao restart usam estado persistido. | **A confirmar:** sobreposição entre startup e intervalos, falha parcial e expiração. Auditoria §6, itens 6 e 10. |
| No HTTP 429 do Albion, respeitar `Retry-After` quando presente, limitar novas tentativas e retomar sem acumular chamadas nem duplicar efeitos. | **Registrado:** recuperação de 429 do Albion, auditoria §3.4. Confirmar espera e fila conforme §6, item 9. |
| `!arrecadação` e variantes somam as taxas de loots aprovados nas últimas 168 h pela data de aprovação, sem arredondar o total. | **Registrado:** `test/eventTaxCommand.test.js`. Cobre variantes, total e fronteiras da janela. |
| Aviso de CTA/taxas exige permissão, mantém cópia única e confirmações persistentes. Lembra membros pendentes a cada 24 h, substitui o lembrete anterior, exclui bots/convidados e permite pausa. | **Registrado:** `test/guildTaxNotice.test.js`. Cobre permissão, persistência após recarga, pausa e deduplicação. |

## 2. Bugs e causas registradas

| Sintoma ou problema | Causa e evidência |
| --- | --- |
| Campanha de 900 milhões e anúncio antigo voltavam ou permaneciam publicados. | A produção mantinha o publicador antigo enquanto sua remoção existia no checkout local. O artefato e os patches manuais não correspondiam a um commit único. Auditoria, resumo e AUD-001. |
| Correções financeiras locais podiam sumir na publicação seguinte. | Uploads falharam e módulos foram copiados diretamente para o contêiner. Um deploy posterior podia sobrescrever essas correções, que não estavam consolidadas no Git. Auditoria, AUD-001/002. |
| Débitos históricos acima do saldo anterior. | Saldo, ledger, transição de estado e política de negativo estavam distribuídos pelas interfaces, sem uma fronteira transacional e de idempotência obrigatória. A auditoria deixa a classificação de cada lançamento em aberto. AUD-005. |
| Gatilhos de voz temporária duplicados. | O teste documentado verifica a deduplicação de gatilhos equivalentes. O caminho exato que criou as cópias não aparece nas fontes consultadas. Auditoria §3.4 e §6, item 8. |
| Discord rejeitava componentes de evento com `COMPONENT_CUSTOM_ID_DUPLICATED`. | Botões da mesma mensagem compartilhavam identificador. O MEMORY registra os sufixos de contexto para diferenciá-los. |
| Albion respondia 429. | A API sinalizou limitação de requisições. A recuperação foi testada. As fontes não identificam o volume ou o job responsável pelo episódio. Auditoria §3.4 e §6, item 9. |
| Republicação de missão associada a Discord 10008. | O código do Discord indica mensagem desconhecida. O encadeamento exato do incidente não está registrado no material consultado. Para regressão, simular a referência obsoleta e exigir reconciliação sem publicação duplicada. |
| Jobs podiam rodar em paralelo e rascunhos abandonados permanecer em memória. | O bloqueio era por grupo de intervalo, permitindo colisão com startup/outros grupos. Rascunhos tinham armazenamento independente e expiração desigual. Achados estruturais AUD-008/009. |
| Node executado divergia do requisito e o health não identificava o build. | `VERSION=latest` delegava a escolha do Node à plataforma e faltava validação da versão efetiva. O health informava disponibilidade, sem commit ou build. AUD-003/004. |

## 3. Funcionalidades e estado

**Ligadas no catálogo documental.**

- **Discord e membros.** Onboarding, cartilha, tutoriais, registro Discord–Albion, revisão, verificação e conciliação de cargos, vinculação de contas, perfis, lista de membros, inatividade, campanha de regularização com contestação e proteção por hierarquia, escala de callers, regras e avisos.
- **Eventos e voz.** Eventos simultâneos, templates, composições, armas, Avalon Full, assistente personalizado, vagas, espectadores, lembretes, cargos temporários, salas, controle de acesso, participação, revisão de loot e pontos de carreira.
- **Financeiro.** Saldo e extrato, ledger, saques, pedidos de pagamento, créditos de evento, depósito rápido/por lista, ajustes e reversões, importação com prévia, exportação e auditoria.
- **Albion e comunidade.** Rankings, fama, temporada, killfeed, killboard, dados operacionais, relatórios, missões, marketplace, jogos atuais e sorteios atuais.
- **Web.** Site público, cartilha, rotina, minigame, killboard e páginas de sorteio. Entrada com Discord, portal do membro, dashboard atual da staff, eventos, financeiro, regear, primetime, intelligence e APIs públicas/autenticadas. A auditoria cita ping-content como área web, sem confirmar todas as suas superfícies separadamente. Caller e Recrutador podem revisar cadastros sem ganhar administração completa.
- **Operação.** Painéis fixos, jobs, migrações, backups, restauração manual e CI. Preservar as permissões, prévias e confirmações de cada superfície.
- **Slash no catálogo da auditoria.** `/setup`, `/notificacoes`, `/cartilha`, `/sincronizar_builds`, `/saldo`, `/saldosgeral`, `/temporada`, `/registro`, `/escala_callers`, `/verificar_membros`, `/ausentes_guild`, `/mesclar_contas`, `/publicar_rank`, `/exportar`, `/importar`, `/sincronizar_albion`, `/inativos`, `/give` e `/verificacao_guild`.
- **Documentadas como locais, com publicação a confirmar.** `!roamingspring` e `!noguildmember` constam na auditoria como alterações locais. `!arrecadação`, `!avisotaxas` e `!pausaravisotaxas` constam no guia de comandos e nas verificações locais recentes.

**Desativadas ou encerradas.**

- Campanha de 900 milhões, anúncio sazonal aposentado e anúncio/agendamento único da defesa antiga da HO. Preservar histórico aplicável e impedir nova publicação por comando, startup ou job.
- Leilões, enquetes manuais e Black For-Fun, OCR de prints, FAQ por palavras-chave, objetivos antigos e ranking semanal antigo desconectado.
- Backend antigo do idle game, painel antigo do membro, dashboard antigo e campanha encerrada do sorteio em massa de 82 prêmios. Os sucessores atuais continuam no catálogo ativo.
- Comandos antigos de auditoria/renomeação de canais e outros comandos que ainda aparecem no guia mas ficaram fora do catálogo ativo auditado, como `/objetivo`, `/list` e agrupamentos antigos `/albion`. Ferramentas manuais e tabelas históricas têm ciclo próprio.

## 4. Armadilhas de Discord e Discloud

### Discord

- **10008 — mensagem desconhecida.** Em limpeza, considerar que a mensagem já foi removida. Em edição de publicação ainda necessária, reconciliar a referência e republicar uma única vez se realmente faltar. Gravar a nova referência e distinguir falha de permissão, rede e rate limit. [Códigos da API](https://docs.discord.com/developers/topics/opcodes-and-status-codes).
- **Timeout de interação.** Enviar resposta inicial em até 3 s. Adiar antes de trabalho lento quando o fluxo permitir e concluir usando a interação já reconhecida. O modal deve abrir como resposta inicial. A janela de follow-up é de até 15 minutos. Timeout da resposta não comprova falha da operação de negócio. [Respostas a interações](https://docs.discord.com/developers/interactions/receiving-and-responding).
- **Componentes.** Identificadores distintos por componente na mesma mensagem. Paginar o assistente em até cinco vagas por modal e atualizar a resposta efêmera entre etapas. O fluxo existente recebe CSV/prints no canal de revisão. [Componentes](https://docs.discord.com/developers/components/reference).
- **Limites de requisição.** Respeitar 429 e `Retry-After`, escalonar publicações e menções em lotes, reutilizar estado/cache limitado e impedir repetição rápida de pedidos que falham. Mencionar um cargo não restringe quem vê a mensagem. [Rate limits](https://support-dev.discord.com/hc/en-us/articles/6223003921559-My-Bot-is-Being-Rate-Limited).
- **Comandos e hierarquia.** A sincronização deve preservar o conjunto autorizado. Limpeza de comandos é manual. Alterações de cargos, canais e membros devem respeitar permissões e hierarquia.

### Discloud

- **Node e `VERSION`.** A auditoria registrou Node 20.20.2 em produção frente ao requisito de projeto de pelo menos 22.12.0 naquele momento. `VERSION=latest` não comprova a versão ativa. Fixar e verificar runtime e binário no bootstrap, confirmar a versão no processo e testar a instalação estrita e os módulos nativos SQLite/voz em Linux.
- **ZIP.** Gerar pacote de um commit aprovado no GitHub e validar manifesto, checksum, conteúdo, variante e aplicativo de destino. Excluir credenciais, SQLite real, backups, dependências instaladas e dados privados. Manter o banco separado do pacote.
- **Aceite.** Confirmar commit, versão e runtime efetivos pelo health e comparar com o manifesto aprovado. Em homologação, usar SQLite sintético e Discord simulado. Testar inicialização, restart, recuperação e dependências nativas. Deploy, restart e restauração de produção exigem autorização própria.
