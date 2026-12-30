# Changelog

## Painel de armas e avisos do !quickevent

O painel aceita reação do administrador que escolheu a arma. O aviso de início ficava no canal porque apenas o cartão era rastreado. Agora o bot guarda o ID do aviso e confere o encerramento antes da remoção. Na inicialização, só recupera avisos recentes com vínculo inequívoco.

## Personalizado completo

- Armas agora podem manter emoji e imagem ao mesmo tempo. Emojis removidos ou recriados são reconciliados por ID e nome normalizado; correspondências ambíguas pedem escolha antes da publicação.
- Templates compartilhados passam a registrar função e arma por vaga e podem ser editados, duplicados, reordenados e excluídos. O catálogo permite editar e excluir armas sem quebrar templates dependentes.
- A criação aceita tempo relativo ou data/hora UTC, preserva o rascunho por quatro horas e mostra uma prévia privada antes da confirmação.
- Imagens externas são validadas, limitadas a 8 MB e anexadas à mensagem. Links de página com `og:image` também são aceitos; falhas são apresentadas antes de criar o evento.
- A migração aditiva 100 preserva os templates antigos como DPS e acrescenta nome do emoji, revisão de template e rascunhos persistentes.

## Correção do índice de contents ativos

- O índice fixado de `ping-content` volta a listar eventos publicados e é reconciliado na inicialização do bot.
- Atualizações concorrentes reutilizam uma única mensagem. Exclusões manuais de publicações também retiram o evento do índice.

## Correção do formulário de CTA

- O formulário de loot e requisitos usa a mesma regra para exibir e ler o estoque de armas de DPS. As políticas sem esse campo e as composições sem DPS voltam a avançar para a escolha de armas.

## Candidata de retenção SQLite

- Compacta e verifica novos snapshots de produção. A retenção planeja arquivamento sem excluir cópias e alerta por quantidade e orçamento de armazenamento.
- A recuperação aceita o formato bruto legado e gzip. A política não acrescenta migrações.

## Eventos V2 · Incremento 4

- Discord e site permitem programar séries com modelos compartilhados, múltiplos dias e horários UTC, prévia e confirmação explícita.
- A série pode ser suspensa. Uma ocorrência futura ainda não publicada pode ser ajustada ou cancelada. A migração 97 persiste as séries e reutiliza a reserva da migração 94.

## Eventos V2 · Incremento 3

- O criador visual do site abre os favoritos do Discord com prévia automática e controles de data, hora, requisitos e vagas. A prévia usa UTC e o fuso do navegador.
- A publicação pelo site e pelo Discord usa a mesma chave por ocorrência. Formulários de modelo e de edição de eventos rejeitam revisões desatualizadas.
- A migração 96 acrescenta versões de edição e preserva as migrações 94 e 95.

## Eventos V2 · Incremento 2

- O painel privado abre na prévia do favorito atualizado mais recentemente. Hoje e amanhã usam a hora favorita do modelo, e a publicação exige confirmação explícita.
- Discord e site usam os mesmos modelos para editar nome, título, local, requisitos e hora favorita, e para duplicar configurações completas. A composição continua no assistente completo.
- A migração 95 adiciona a hora favorita à tabela de modelos. Cada ocorrência de um favorito usa a chave durável de publicação do incremento 1, mesmo quando o painel é aberto mais de uma vez.

## Eventos V2 · Incremento 1

- Eventos com composição visual compatível podem repetir a última configuração ou usar uma configuração salva. O fluxo rápido abre a data em UTC, sugere a hora e apresenta uma prévia privada com horário local do Discord antes da confirmação.
- A migração aditiva 94 associa cada confirmação rápida a um único evento. Em caso de resposta incerta, o bot procura a publicação existente e informa o mesmo código.

## Correções pós-publicação

- O lockfile registra ws 8.23.1 para o Gateway e a voz do Discord. A versão corrige o aviso GHSA-37g9-w4hg-h9qr.
- O backup diário compara os timestamps UTC do SQLite sem depender do fuso do processo. O incidente de 02/12 deslocou o primeiro ciclo elegível das 11h05 para as 14h05.
- O Top 5 PvE e o killfeed usam a mesma origem do Albion em produção. Em 02/12 ambos receberam HTTP 429 em ciclos coincidentes. O Albion não revelou a cota nem o critério de agrupamento nos logs disponíveis. A fila compartilhada respeita `Retry-After` e, sem esse cabeçalho, aplica espera progressiva de 5 a 60 segundos. O ranking espaça os pedidos em 1,5 segundo e reutiliza por seis horas somente IDs confirmados, consultando fama e guilda a cada rodada.

## Fase 6 · Correções de temporada

- A limpeza da temporada 33 exige chave histórica exata, identidade da mensagem, autoria do bot e título completo. Referências conflitantes e anúncios de outras temporadas são preservados.
- O pacote sintético usa a data do arquivo histórico versionado. Discord e web identificam o ranking como arquivo e apresentam indisponibilidade quando a captura estiver ausente ou inválida.

## Fase 6 · Preparação da publicação

- Documentada a ordem de integração dos drafts, verificação do artefato, corte financeiro, observação e retorno com preservação das escritas posteriores.

## Fase 5 · Catálogo e classificação

- Atualizadas as listas de comandos, painéis e permissões a partir do runtime. Classificados os nove módulos fora do entrypoint, com evidência de uso em scripts e testes.

## Fase 4 · Extrações incrementais

- Extraído o dispatcher de mensagens com teste de contrato dos seis handlers, da ordem de chamada e dos logs de rejeição.
- Extraídos os listeners de membros e voz, as transações de saque do portal, a localização de publicações e as respostas HTTP.
- Reutilizados o parser delimitado, a normalização de chaves Albion e a espera do cliente Albion. As políticas de retentativa do Discord preservam seus limites próprios.
- Separadas as definições de migração em dois arquivos, com as 91 versões, o SQL e a ordem preservados.

## Fase 3 · Agendamento e estado efêmero

- Compartilha definições das rotinas recorrentes entre inicialização, timers e gatilhos de voz. Evita sobreposição por job e mantém contadores operacionais.
- Aplica expiração aos rascunhos e prévias em memória. Preserva os prazos próprios e registra a quantidade de entradas no monitor.

## Fase 2 · Proteção financeira

- Torna atômicos saldo, ledger, status financeiro e auditoria. Usa o estado anterior como condição das transições.
- Exige uma chave única nos lançamentos novos e preserva a compatibilidade de leitura dos lançamentos históricos.
- Impede duplicidade de confirmação de doação e recusa importação CSV se o saldo mudou desde a prévia.
- Preserva saldos negativos autorizados em ajuste, estorno e CSV. A reconciliação somente leitura informa as divergências sem aplicar correções.
- Preserva o crédito único da recompensa de defesa quando uma conta já premiada é vinculada a outra.

## Candidato das Fases 0 e 1

- Preserva o conjunto de mudanças locais na branch de reconciliação.
- Recupera a republicação de missões removidas e a atualização condicional do ID da mensagem.
- Recupera a fila e a política de retentativas da produção para killfeed e relatórios de batalha.
- Identifica o commit, a versão e o manifesto do pacote no log de inicialização e em `/health`.
- Adiciona validação de configuração, cobertura, auditoria de dependências e publicação condicionada do artefato de CI.
- Atualiza `undici` no lockfile, mantém Node 22.12 como mínimo e usa o seletor `latest` documentado na Discloud. A versão efetiva do provedor fica sujeita à homologação antes do deploy.
- Reconcilia a retenção de produção, recupera rotinas operacionais ativas e exige identidade válida na regra de proprietário.
- Exercita o rollback de SQLite com checksum e backup de emergência.
- Impede disparos concorrentes do mesmo backup CSV dentro de um processo. Exercita retentativa e persistência da deduplicação após reabrir o SQLite.
- Fixa o Node 22.23.5 pelo pacote Discloud, com distribuição oficial Linux x64 verificada por SHA-256 e instalação estrita do lockfile.
- Valida no CI a geração e extração das variantes de release e homologação. A variante de homologação usa dados sintéticos e identificador separado.
