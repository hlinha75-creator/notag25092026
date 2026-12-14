# Operacao

## Ambiente Principal

Fluxo atual:

1. Desenvolvimento local no VS Code.
2. Execucao/publicacao no Discloud.

O bot tambem pode rodar localmente para teste, desde que o `.env` esteja preenchido e o token seja valido.

## Requisitos

- Node.js 20 ou superior.
- NPM.
- Token de bot Discord.
- Servidor Discord da Notag.
- Banco SQLite em `data/notag.sqlite`.

## Instalar Dependencias

```bash
npm install
```

## Configurar `.env`

Copie:

```bash
copy .env.example .env
```

Preencha:

```env
DISCORD_TOKEN=
DISCORD_WEBHOOK_URL=
CLIENT_ID=1465328470312747181
GUILD_ID=1480232409105699030
RAID_AVALON_CHANNEL_ID=
RAID_AVALON_MESSAGE_ID=
DATABASE_PATH=./data/notag.sqlite
NODE_ENV=production
```

## Variaveis

| Variavel | Uso |
| --- | --- |
| `DISCORD_TOKEN` | Token do bot. Sensivel. Nunca commitar. |
| `DISCORD_WEBHOOK_URL` | Webhook opcional. A confirmar onde e usado hoje. |
| `CLIENT_ID` | ID da aplicacao/bot no Discord. |
| `GUILD_ID` | ID do servidor Notag. |
| `RAID_AVALON_CHANNEL_ID` | Canal especifico de Raid Avalon. A confirmar uso atual. |
| `RAID_AVALON_MESSAGE_ID` | Mensagem especifica de Raid Avalon. A confirmar uso atual. |
| `DATABASE_PATH` | Caminho do banco SQLite. Padrao: `./data/notag.sqlite`. |
| `NODE_ENV` | Ambiente: `development` ou `production`. |

## Rodar Localmente

```bash
npm start
```

Ao iniciar, o bot:

- aplica migrações pendentes após criar um snapshot;
- marca eventos que estavam rodando para revisao se necessario;
- fecha sessoes de voz abertas;
- conecta no Discord;
- inicia rotinas periodicas.

## Registrar Comandos

```bash
npm run deploy:commands
```

Rode quando mudar `src/commands/definitions.js`.

## Limpar Comandos

```bash
npm run clear:commands
```

Use se o Discord ficou com comando antigo ou duplicado.

Depois rode:

```bash
npm run deploy:commands
```

## Atualizar Paineis

No Discord:

```text
/setup
```

Isso recria/atualiza paineis fixos nos canais configurados em `src/config/ids.js`.

## Backups

O bot mantém duas rotinas automáticas:

- **Snapshot SQLite pré-migração.** Se houver migrações pendentes, o bot só as aplica depois de salvar o snapshot. A cota de backups pode bloquear essa inicialização.
- **CSV diário de saldos no Discord.** O bot verifica ao conectar e a cada hora. O envio respeita 24 horas de intervalo e usa o canal de arquivo.

Pagamentos, operações financeiras e importações no bot e no painel funcionam mesmo quando a cota de backups está cheia. Os arquivos existentes continuam no lugar e o arquivador automático do PR #14 permanece pausado.

O comando `!backup` entrega CSV e HTML por DM ao dono da guilda. `!backup completo` acrescenta um SQLite verificado da mesma leitura. Ambos preservam o estoque existente.

A rota `/bktotal` oferece ao dono da guilda um pacote único para migração. Depois do login Discord, ela gera sob demanda um ZIP com o SQLite verificado, todas as tabelas em CSV, páginas HTML por membro, reconciliação financeira, manifesto e hashes SHA-256. A rota usa CSRF, não permite cache e remove o arquivo temporário ao concluir ou falhar.

Procedimento seguro:

1. Abra `https://notag.discloud.app/bktotal` com a conta dona da guilda.
2. Gere o pacote fora de uma janela de pagamentos, quando possível.
3. Guarde o download em local restrito fora da Discloud.
4. Confira `SHA256SUMS.txt` e revise `csv/inconsistencias.csv`.
5. Preserve também o `!backup completo` antes de qualquer corte ou migração.

Gerar o pacote não autoriza restauração, importação no projeto novo, merge ou deploy.

As ferramentas de linha de comando são executadas manualmente. A rotina de restauração mantém a cópia de emergência do banco substituído. Para solicitar um backup manual pela linha de comando:

```bash
npm run backup:db
```

E restore manual:

```bash
npm run restore:db
```

Cuidados:

- antes de restaurar, confira qual backup sera usado;
- nunca restaure por impulso se o bot esta em producao;
- se possivel, pare o bot antes de restaurar banco.

## Rotinas Automaticas Do Bot

Quando fica online, o bot agenda:

- atualizar mensagens de eventos em andamento a cada 60s;
- verificar avisos de inicio de evento a cada 30s;
- processar escolhas vencidas da campanha a cada 10 min;
- atualizar progresso da campanha a cada 10 min;
- limpar canais de revisao expirados a cada 1h;
- limpar cargos temporarios de evento expirados ou orfaos no inicio e a cada 1h;
- postar backup diario de saldos se necessario a cada 1h;
- postar lembrete semanal Albion se necessario;
- postar previa mensal de inatividade se necessario.

## Discloud

Existe `discloud.config`.

### Deploy Automatico

O repositorio possui CI em `.github/workflows/ci.yml`. O deploy automatico da
Discloud ainda precisa ser conectado a um repositorio remoto; ate isso acontecer,
a publicacao continua manual.

Configuracao unica no GitHub:

1. Confirmar qual repositorio GitHub sera o oficial.
2. Configurar o remote e publicar a branch `main`.
3. Somente depois adicionar `DISCLOUD_TOKEN` e um workflow de deploy validado.

O pacote respeita `.discloudignore` e bloqueia o envio de `.env`, `node_modules`,
arquivos do Git e bancos SQLite. Os testes precisam passar antes da publicacao.

Alteracoes em `src/commands/definitions.js` ainda exigem o registro dos comandos
com `npm run deploy:commands` em um ambiente que tenha `DISCORD_TOKEN`.

Antes de subir:

1. Confirmar `.env` no ambiente da Discloud.
2. Confirmar `DATABASE_PATH`.
3. Garantir que `data/notag.sqlite` correto esta disponivel, se o deploy depender dele.
4. Rodar `npm run deploy:commands` quando comandos mudarem.
5. Ver logs de inicializacao.

## Checklist Depois De Deploy

- Bot apareceu online.
- `/setup` funciona.
- Painel ADM atualiza.
- `/saldo` responde.
- Criar evento de teste se for ambiente seguro.
- Conferir se banco usado e o certo.
- Conferir se logs nao mostram erro de migration.

## Quando Algo Der Errado

1. Veja log do bot.
2. Confira se `.env` esta correto.
3. Confira se o token nao expirou/trocou.
4. Confira se o banco existe em `DATABASE_PATH`.
5. Confira se os IDs de canais/cargos em `src/config/ids.js` ainda existem.
6. Rode `/auditar_canais` para comparar canais conhecidos pelo bot.
7. Se comandos sumiram, rode `npm run deploy:commands`.
