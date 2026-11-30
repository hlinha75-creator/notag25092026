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

Em produção, a política mantém as 30 cópias mais recentes e um ponto por dia UTC dos últimos 30 dias. A data de criação vem do nome gerenciado, de modo que copiar o arquivo não estende sua retenção. Em desenvolvimento, o arquivamento mantém a janela local de sete dias.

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
