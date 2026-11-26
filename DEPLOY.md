# Build, deploy e recuperação

O repositório GitHub é a fonte de código para futuras releases. A integração entra por pull request no `main` protegido. O CI gera o ZIP e o SHA-256 apenas no `main` após as verificações. Uma falha interrompe a geração do artefato. Confirme a identidade e o resultado do CI antes de solicitar autorização de deploy.

1. Baixe o ZIP e o checksum do commit aprovado. Compare o SHA-256 antes de extrair.
2. Compare o commit do manifesto e execute `node scripts/verifyArtifact.js <diretório> <commit> <sha256-do-manifesto>` a partir de um checkout confiável. Use o manifesto do artefato aprovado como referência independente.
3. Valide Node 22 e a configuração no ambiente de homologação. Faça uma cópia externa verificável da aplicação e do SQLite.
4. Após autorização, instale o artefato e confira `/health`, o log de inicialização e os arquivos em disco. A identidade em `/health` representa o manifesto declarado. A verificação de arquivos é uma checagem adicional contra alterações manuais.
5. Em caso de falha, preserve logs e dados recentes. Valide a compatibilidade de esquema antes de reutilizar o artefato anterior. Restaure o banco apenas com autorização, processo parado e após ensaio em cópia.

Para ensaiar recuperação, extraia o backup em diretório restrito, valide o SHA-256 e produza um SQLite independente com a API de backup. Abra a cópia em modo somente leitura e execute `integrity_check` e `foreign_key_check` antes de testar migrações. O bundle do GitHub pode ser verificado com `git bundle verify` a partir de um repositório e recuperado em outro diretório com `git clone <caminho-do-bundle>`.
