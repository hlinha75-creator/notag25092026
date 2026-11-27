# Build, deploy e recuperação

O repositório GitHub é a fonte de código para futuras releases. A integração entra por pull request no `main` protegido. O CI gera o ZIP e o SHA-256 apenas no `main` após as verificações. Uma falha interrompe a geração do artefato. Confirme a identidade e o resultado do CI antes de solicitar autorização de deploy.

1. Baixe o ZIP e o checksum do commit aprovado. Compare o SHA-256 antes de extrair.
2. Compare o commit do manifesto e execute `node scripts/verifyArtifact.js <diretório> <commit> <sha256-do-manifesto>` a partir de um checkout confiável. Use o manifesto do artefato aprovado como referência independente.
3. Valide Node 22 e a configuração no ambiente de homologação. Faça uma cópia externa verificável da aplicação e do SQLite.
4. Após autorização, instale o artefato e confira `/health`, o log de inicialização e os arquivos em disco. A identidade em `/health` representa o manifesto declarado. A verificação de arquivos é uma checagem adicional contra alterações manuais.
5. Em caso de falha, preserve logs e dados recentes. Valide a compatibilidade de esquema antes de reutilizar o artefato anterior. Restaure o banco apenas com autorização, processo parado e após ensaio em cópia.

Para ensaiar recuperação, extraia o backup em diretório restrito, valide o SHA-256 e produza um SQLite independente com a API de backup. Abra a cópia em modo somente leitura e execute `integrity_check` e `foreign_key_check` antes de testar migrações. O bundle do GitHub pode ser verificado com `git bundle verify` a partir de um repositório e recuperado em outro diretório com `git clone <caminho-do-bundle>`.

O teste de rollback em `test/reconciliation.test.js` usa dois SQLite temporários. Ele verifica a recusa de checksum inválido, a restauração com checksum correto e a recuperação do estado anterior pelo backup de emergência.

Em produção, a política mantém as 30 cópias mais recentes e um ponto por dia UTC dos últimos 30 dias. A data de criação vem do nome gerenciado, de modo que copiar o arquivo não estende sua retenção. Em desenvolvimento, o arquivamento mantém a janela local de sete dias.

O candidato usa `VERSION=latest`, seletor documentado pela Discloud. Ele acompanha o LTS escolhido pelo provedor. A produção observada executava Node 20.20.2, abaixo do mínimo de 22.12 do pacote e da dependência de voz. Antes de aprovar qualquer release, confirme o Node efetivamente resolvido em uma aplicação isolada do provedor. Use o mesmo major no CI e na homologação. Documente a seleção se a Discloud oferecer um valor fixo para Node 22. [Versões da Discloud](https://docs.discloud.com/configurations/discloud.config/versions)

No painel autenticado do aplicativo, confirme repositório, branch acompanhada e estado do Auto Deploy. O GitHub exibe o workflow de CI e os webhooks do repositório, enquanto a integração por OAuth também é configurada na Discloud. Registre a evidência de ambas as pontas antes de autorizar o primeiro push. [Integração GitHub da Discloud](https://discloud.com/github)

Com Docker disponível, crie a imagem de homologação de um checkout limpo usando somente o conteúdo versionado. Use Bash ou PowerShell 7.4+ para preservar o TAR binário:

```text
git archive --format=tar HEAD | docker build -f test/linux/Dockerfile -t notag-homologacao -
docker run --rm --network none notag-homologacao
```

A instalação das dependências acontece no build. A execução fica sem rede externa, volumes ou credenciais reais. O ensaio de ciclo de vida usa um SQLite descartável e simula o login do Discord enquanto usa o servidor HTTP real em loopback. O Linux recebe SIGTERM do sistema. No Windows o fixture aciona o mesmo handler por IPC.

No WSL2, extraia um `git archive` em diretório próprio no sistema Linux e instale a distribuição verificada de Node 22 no diretório de ensaio. Execute `npm ci --engine-strict` durante a preparação. Rode os testes com usuário sem privilégios, ambiente limpo e namespace de rede com apenas loopback. Registre versão do Node, ABI, glibc, integridade do SQLite e a execução do teste de SIGTERM. A versão de Linux observada na produção serve de referência para a compatibilidade de módulos nativos.
