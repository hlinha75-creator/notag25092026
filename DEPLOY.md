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

Confirme o valor de `VERSION` e a versão efetiva na Discloud antes de aprovar qualquer release. O teste local em Node 22 cobre a aplicação e suas dependências, enquanto a tabela oficial de versões não lista o valor literal `22`.

Com Docker disponível, crie a imagem de homologação de um checkout limpo usando somente o conteúdo versionado. Use Bash ou PowerShell 7.4+ para preservar o TAR binário:

```text
git archive --format=tar HEAD | docker build -f test/linux/Dockerfile -t notag-homologacao -
docker run --rm --network none notag-homologacao
```

A instalação das dependências acontece no build. A execução fica sem rede externa, volumes ou credenciais reais. O ensaio de ciclo de vida usa um SQLite descartável e simula o login do Discord enquanto usa o servidor HTTP real em loopback.
