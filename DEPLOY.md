# Publicação e recuperação da NOTAG

## Publicação de rotina

A produção roda no app `notag`. A homologação `notag-hml-8d4a61` fica desligada entre ensaios. Os testes de rotina usam uma cópia local, SQLite sintético e Discord simulado. Reserve a homologação remota para casos que dependam da Discloud e o navegador ou Discord desktop para validar a interação real que mudou.

1. O Codex testa a alteração e confere os checks do PR. Depois do merge autorizado, confira o CI da `main` e identifique o commit que será publicado.
2. Lucas roda `!backup completo` por DM, guarda os relatórios e todas as partes do SQLite, e confere o SHA-256 informado pelo bot. Para restaurar um arquivo dividido, junte as partes na ordem dos sufixos e compare o SHA-256 do gzip reconstituído.
3. Escolha uma janela entre eventos e operações financeiras em andamento. Se houver uma migração pendente, siga também as checagens da seção abaixo.
4. Lucas prepara e envia o ZIP do commit aprovado ao app `notag`. Use o artefato de release do CI ou gere a variante `release` num checkout limpo da `main` com `node scripts/packageDiscloud.js <diretório-novo> release` e compacte o conteúdo a partir da raiz gerada. Confira o commit, a variante e o ID `notag`. O pacote de release inclui apenas os arquivos versionados previstos pelo empacotador.
5. O Codex confere `/health`, o commit esperado, a prontidão de SQLite e Discord e a função que mudou. Registre o resultado.

O `!backup` entrega CSV e HTML de saldos, lançamentos, eventos e participantes. O `!backup completo` acrescenta um SQLite consistente e verificado, que permite restaurar o banco. Guarde as cópias fora da Discloud, em local restrito. A rotina padrão usa essa cópia manual. Em incidentes ou quando for necessário reproduzir o ponto exato após a última escrita, combine uma janela para interromper os escritores e obter um SQLite consistente desse ponto.

## Snapshot pré-migração

Quando há migrações pendentes, o bot gera um snapshot do estado **anterior** do SQLite antes de aplicar a primeira migração. Em produção, o snapshot inclui as transações confirmadas do WAL, passa por verificação de integridade, é compactado e tem o conteúdo do gzip conferido. Num início com o esquema atualizado, essa etapa é dispensada pelo código.

Antes de publicar uma migração, confira o esquema em produção, o resultado em cópia isolada e o espaço tanto no disco quanto na cota `BACKUP_MAX_BYTES`. O comando `npm run backup:plan` lista a ocupação de `data/backups` e `data/manual-download`, os snapshots protegidos e os elegíveis para arquivamento. Considere o arquivo temporário bruto e o gzip durante a geração. Se a cota impedir a gravação, a migração fica pendente e o bot para na inicialização. Resolva a capacidade antes do envio.

O snapshot pré-migração serve como ponto de recuperação dentro da hospedagem. O `!backup completo` guardado por Lucas fornece uma cópia externa. Antes de restaurar, confira integridade, chaves estrangeiras, esquema e último lançamento financeiro em cópia. Uma restauração pode descartar escritas posteriores ao ponto escolhido. Restaure somente com autorização específica e com os escritores parados.

## Eventos, relatórios e pagamentos

Preserve a gravação de eventos e sessões no SQLite e a recuperação de eventos em andamento após reinício. O bot tenta retomar as sessões na voz quando encontra o canal e os participantes. Casos sem dados suficientes seguem para revisão. Preserve a retomada de revisões interrompidas e a reconciliação das mensagens de revisão e do financeiro no Discord.

Mantenha os pagamentos transacionais, a resolução das contas vinculadas e a proteção contra duplicidade. Após falha ou timeout, primeiro consulte o ledger e o estado do evento. Em mudanças nesses fluxos, teste em cópia isolada a reinicialização no meio do evento, a falha entre encerramento e publicação da revisão e a repetição da aprovação. O CSV diário de saldos continua ativo.

## Capacidade e arquivamento

O [PR #14](https://github.com/hlinha75-creator/notag25092026/pull/14) contém o arquivador automático e segue pausado. O plano de retenção lista arquivos, e a política atual preserva os backups existentes. Qualquer retomada do arquivador requer autorização própria. Uma retirada autorizada exige validar elegibilidade, integridade e recuperação das cópias criptografadas antes de retirar o original.

## Ensaios específicos e recuperação

Para alterações no runtime, confira o Node fixado em `.node-version`, o SHA-256 no bootstrap, a instalação estrita e os módulos nativos em Linux. Se precisar da Discloud, use a variante `homologation` com ID `notag-hml-8d4a61`, SQLite sintético próprio e Discord simulado. Desligue a homologação ao fim do ensaio.

Em incidente, registre a versão em execução, o horário, o esquema e o último ID do ledger. Preserve os logs e o banco mais recente. Para voltar o código, confirme se o artefato anterior aceita o esquema atual. Se houve novas escritas, mantenha a versão mais recente dos dados e ensaie a recuperação em cópia isolada. Depois de autorização, `npm run restore:db -- <snapshot.sqlite[.gz]> CONFIRMAR BOT_PARADO` é o caminho para restaurar o arquivo verificado.

O [runbook histórico](https://github.com/hlinha75-creator/notag25092026/blob/2b880f7/DEPLOY.md) contém os ensaios do esquema 93, as medições de runtime e o procedimento de corte integral da publicação anterior.
