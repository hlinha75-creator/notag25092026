# Comandos E Paineis

## Como Registrar Comandos

O bot sincroniza automaticamente os comandos slash da guild quando fica online. Os comandos abaixo continuam disponiveis para manutencao manual ou diagnostico:

```bash
npm run deploy:commands
```

Se comandos antigos ficarem presos no Discord, use com cuidado. `clear:commands` nunca deve ser executado automaticamente:

```bash
npm run clear:commands
npm run deploy:commands
```

## Comandos Slash

O registro entregue pelo bot vem de [src/commands/definitions.js](../src/commands/definitions.js). As permissões de execução são verificadas pelos handlers.

| Comando | Uso |
| --- | --- |
| /setup | Publica ou atualiza os painéis fixos para a equipe autorizada. |
| /notificacoes | Escolhe quais avisos de evento receber por DM. |
| /cartilha | Abre a Academia NOTAG ou mostra o progresso. |
| /sincronizar_builds | Sincroniza ícones e builds do fórum. |
| /saldo | Consulta o próprio saldo. A equipe autorizada pode consultar outro membro. |
| /saldosgeral | Mostra a dívida da guilda com os membros, com exportação. |
| /temporada | Consulta pontos Black com pontos ou ranking. |
| /registro | Abre o formulário de cadastro de nick Albion. |
| /escala_callers | Publica a escala interativa de horários e conteúdos. |
| /verificar_membros | Filtra membros pelo tempo desde a entrada no Discord. |
| /ausentes_guild | Lista usuários com cargo Membro ausentes da lista da guilda. |
| /mesclar_contas | Mostra uma prévia de vinculação de duas contas para confirmação da equipe autorizada. |
| /publicar_rank | Publica o ranking de fama diário ou semanal. |
| /exportar | Exporta saldos, transações, auditoria, voz e membros Discord em HTML com opção CSV. |
| /importar | Abre a importação de saldos com prévia e confirmação. |
| /sincronizar_albion | Importa membros e dados manuais de fama conforme as opções registradas. |
| /inativos | Gera prévia de inatividade de eventos ou convidados. |
| /give | Cria, edita, cancela, encerra ou refaz sorteios. |
| /verificacao_guild | Inicia, confirma, atualiza, consulta ou finaliza a verificação em voz. |

## Comandos de mensagem e ferramentas

### `!cta`

Caller, Staff, ADM e Recrutador podem iniciar o assistente. Ele pergunta título, descrição e início (por exemplo, `30m`, `2h` ou uma data/hora UTC futura), depois pede os 20 espaços da composição em uma mensagem com emoji e nome de arma, e uma imagem anexada da build geral. Mostra uma prévia completa antes de publicar; responda `CONFIRMAR`, `EDITAR` para recomeçar ou `CANCELAR`. Cada resposta deve chegar em até cinco minutos.

O evento interativo é publicado em <#1526954695938019490>, e o bot copia a imagem para a publicação.

- **!noguildmember** compara a lista da guild no Albion com o servidor. Quem tem permissão de aprovar cadastros ou importar CSV envia o comando, e o bot pede no mesmo canal a lista em CSV, TSV ou TXT com a coluna `Character Name` (também aceita a tabela colada na mensagem), com cinco minutos para resposta ou `cancelar`. Os nomes são comparados com apelido, nome global, usuário do Discord e vínculos Albion já cadastrados. Bots são ignorados. As pessoas do servidor fora da lista são publicadas e mencionadas no canal de inatividade (<#1518215036030685214>). Em seguida, quem executou pode confirmar ou cancelar a expulsão em até cinco minutos. A expulsão exige **Expulsar membros** e respeita a hierarquia de cargos. O bot tenta avisar cada pessoa por DM antes, e o resumo informa quantas foram expulsas e quantas não receberam a DM.
- **!arrecadação** mostra as taxas dos loots aprovados no bot nas últimas 168 horas. Também aceita `!arrecadacao` e `!arredação`. Consulte a taxa da prata do chão no painel da guilda no Albion.
- **!backup** envia em DM quatro CSVs e quatro HTMLs: saldos, lançamentos, eventos e participantes. Só o ID exato do dono da guilda configurada pode solicitar, pelo servidor ou por DM. IDs vinculados aparecem com a conta principal. Abra o HTML para consultar os valores e IDs sem conversão de formato por um aplicativo de planilha.
- **!backup completo** inclui um SQLite consistente da mesma leitura, compactado como `.sqlite.gz` e acompanhado de SHA-256. Se houver partes numeradas, reúna todas na mesma pasta, combine a partir da parte `.001` e descompacte o gzip. A área de backups do bot não é usada para essa exportação.
- **!avisotaxas** publica o aviso de CTA e taxas em **#avisos**, com confirmação de leitura. A cada 24 horas, o bot substitui os lembretes no tópico do aviso e menciona os membros pendentes. Staff, ADM e dono podem publicar e usar `!pausaravisotaxas` para suspender os lembretes.
- **!roamingspring** entra pelo dispatcher de mensagens e segue as permissões e regras do comando.
- **npm run audit:channels** é a ferramenta CLI de inventário de canais.
- **npm run rename:channels** mostra a prévia de alterações. A execução com --apply altera canais e exige autorização operacional.

## Painéis fixos

O catálogo de [src/modules/setup/panels.js](../src/modules/setup/panels.js) inclui os seguintes painéis.

| Painel | Uso |
| --- | --- |
| Criar evento | Assistente por tipo, criador visual do site e planilha de composições. |
| Registro | Cadastro de nick e acesso ao perfil do membro. |
| Saldo | Consulta, saque e solicitação de pagamento pelo botão Service. |
| ADM | Fila e ações de administração, finanças, eventos e membros. |
| Depósito | Criação de depósito individual ou por lista. |
| Arquivar | Saldo, logs financeiros, auditoria, Discord x Albion e importação. |
| Academia do membro | Trilhas de onboarding do membro. |
| Tutorial Staff | Material operacional da equipe. |

## Permissões internas

As permissões vêm de [src/config/permissions.js](../src/config/permissions.js). O dono da guilda passa pelas verificações de grupo.

| Ação | Cargos |
| --- | --- |
| createEvent | caller, staff, adm, recruiter |
| approvePayment | staff, adm, treasurer |
| importCsv | staff, adm, treasurer |
| withdrawBalance | staff, adm, treasurer |
| approveRegistration | staff, adm, recruiter |
| assumeEvent | staff, caller, treasurer, recruiter, adm |

O inventário de módulos históricos está em [AUDITORIA.md](../AUDITORIA.md#fase-5--limpeza-autorizada).
