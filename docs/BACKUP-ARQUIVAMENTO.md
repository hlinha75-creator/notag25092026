# Arquivamento de snapshots SQLite

## Dimensionamento em 09/12/2026

Consulta somente leitura no SHA 0197378. O orçamento de 240 MB tinha 239.243.359 bytes ocupados e 756.641 bytes livres. A estimativa operacional comportava zero aprovações. Os dez gzip mais recentes mediam 16,18 a 16,35 MB. O snapshot recusado para o #397 mediu 16.365.360 bytes. Dois pagamentos desse tamanho pedem 32,73 MB livres.

A consulta ao ledger de sete dias encontrou até nove pagamentos de eventos e saques no mesmo dia UTC e quatro em 15 minutos. Essa taxa exclui outros snapshots, como inicializações e ajustes manuais. O SQLite lógico tinha 170.672.128 bytes, WAL de 4,17 MB e SHM de 32 KiB. O caminho síncrono mantém o SQLite materializado e o gzip na pasta temporária simultaneamente. O pico adicional estimado é de 187 MB por backup, além dos arquivos existentes e de crescimento do WAL. Use cerca de 210 MB de margem temporária para esse tamanho de banco. O valor livre de statfs mede o filesystem do contêiner e não comprova o limite contratado da Discloud.

Por padrão, o arquivador inicia com até cinco snapshots estimados livres e tenta deixar seis. Configure a reserva com BACKUP_ARCHIVE_TARGET_SNAPSHOTS. O gatilho é o menor entre cinco e a reserva menos um. A cada retirada, escolha o menor arquivo elegível que cubra a falta. Quando nenhum arquivo bastar sozinho, comece pelo maior e recalcule após cada retirada. Isso minimiza a quantidade de originais retirados para o estoque atual. O servidor reconfirma a escolha antes de retirar o original. A estimativa usa o maior entre 18 MB e o maior dos dez snapshots recentes acrescido de 10%. Com a medida atual, os limiares são **90 MB livres para iniciar** e **108 MB livres como meta**. Os 240 MB continuam como teto. O worker roda a cada cinco minutos e o bot verifica o aviso a cada minuto. A proteção não garante disponibilidade para picos superiores à margem ou quando o volume dos itens protegidos impede alcançar a meta.

## Escopo e segurança

- A retenção usa o inventário existente e protege os três snapshots mais recentes, marcos de migração, deploy e restauração, além dos backups manuais. Arquivos desconhecidos, snapshots brutos, arquivos com auxiliares e snapshots já acompanhados de .sha256 ficam para o procedimento manual anterior.
- O worker usa a CLI oficial, num processo separado dos pagamentos. Cada bloco transferido tem envelope AES-256-GCM com chave protegida por RSA efêmero. As duas cópias finais são Age e contêm os bytes exatos do .sqlite.gz original.
- O worker confere o SHA-256 do gzip recebido, calcula o SHA-256 dos dois Age e restaura ambos em área isolada. Confere identidade byte a byte do gzip, integridade SQLite e chaves estrangeiras. Registra o recibo local e só então envia uma autorização Ed25519 vinculada ao aplicativo, ao arquivo e à data da verificação. A Discloud revalida a retenção, identidade e o SHA-256 antes de retirar o original. O worker opera um snapshot por vez.
- Após um reinício, o nome determinístico da cópia permite reaproveitar arquivos Age existentes. Toda nova tentativa restaura e confere as duas cópias novamente. Em falha ou volume ausente, o original fica na Discloud. Se a confirmação da retirada falhar por rede, consulte o inventário e o recibo antes de repetir. Uma cópia externa inconsistente exige intervenção. O worker preserva o arquivo e sinaliza a falha.
- O caminho de pagamento mantém o snapshot anterior à escrita e a transação financeira idempotente. Se o teto for atingido, a aprovação fica bloqueada. O bot pode iniciar e emitir o alerta quando somente o snapshot adicional de inicialização excede o teto. Outros erros de inicialização continuam visíveis.
- Com dois processos escritores, o SQLite pode retornar SQLITE_BUSY se o primeiro snapshot exceder o timeout de escrita. Confira status e ledger antes de repetir a mesma aprovação. O arquivador opera fora dessa transação e não usa o lock do escritor.
- O alerta chega em financeiro-staff e informa bytes livres, quantidade estimada de pagamentos e ação. Uma falha do computador ou da rede aparece como ausência de sinal do worker após 15 minutos. A ausência de candidatos indica necessidade de revisar o estoque protegido na operação manual. A rotina não descarta os arquivos Age.

## Configuração do computador e pendrive

1. Valide primeiro num app isolado e com dados sintéticos. Da pasta candidata, instale com `npm ci --engine-strict`. Use Node 22, Age instalado, CLI autenticada no usuário da tarefa e a identidade de restauração guardada localmente.
2. Use uma área temporária NTFS criptografada por EFS, com ACL restrita. O script verifica EFS no Windows. No Linux, monte a área sobre armazenamento criptografado e restrinja ao proprietário. Se o worker for encerrado à força, confira as pastas temporárias dentro dessa área antes de removê-las. O backup Age e as chaves ficam fora do repositório.
3. Escolha diretórios existentes em dois volumes independentes. Em cada um crie um arquivo .notag-archive-volume com um identificador diferente. O worker valida o identificador e o dispositivo para evitar escrita acidental após troca da letra do pendrive.
4. Gere um par Ed25519 dedicado aos recibos no computador. Exporte a chave privada PKCS#8 em PEM protegida por ACL e a pública SPKI em PEM. Configure unicamente a pública em Base64 (PEM completo) e o sinalizador no ambiente da aplicação isolada. Exemplo de geração de configuração pública sem exibir a chave privada no terminal:

```powershell
node -e "const fs=require('node:fs'); const c=require('node:crypto'); const k=c.generateKeyPairSync('ed25519'); fs.writeFileSync(process.argv[1],k.privateKey.export({type:'pkcs8',format:'pem'}),{flag:'wx'}); console.log(Buffer.from(k.publicKey.export({type:'spki',format:'pem'})).toString('base64'))" 'C:\ArquivosRestritos\notag-archive-receipts.pem'
```

5. No app de homologação configure BACKUP_ARCHIVE_AUTOMATION=1 e BACKUP_ARCHIVE_PUBLIC_KEY com a saída acima. A configuração de produção fica para uma autorização separada. Crie o JSON de configuração fora do checkout. Campos usados pelo worker:

```json
{
  "app": "notag-hml-8d4a61",
  "runtime": "/home/node/.runtime/node-v22.23.5/bin/node",
  "discloudCli": "C:/Program Files/Discloud/cli/discloud.exe",
  "ageExecutable": "C:/CAMINHO/age.exe",
  "ageRecipient": "age1...",
  "ageIdentity": "C:/ArquivosRestritos/recuperacao.agekey",
  "signingKeyFile": "C:/ArquivosRestritos/notag-archive-receipts.pem",
  "scratch": "C:/ArquivosRestritos/TemporarioEFS",
  "receipts": "C:/ArquivosRestritos/recibos-notag.jsonl",
  "computer": { "directory": "C:/NOTAG_BACKUPS", "marker": "id-unico-computador" },
  "removable": { "directory": "E:/NOTAG_BACKUPS", "marker": "id-unico-pendrive" }
}
```

6. Valide o caminho absoluto do runtime na hospedagem. Faça uma execução de ponta a ponta com `node scripts/runBackupArchive.js C:/ArquivosRestritos/config-notag.json` e confira a saída. No Agendador do Windows use os caminhos absolutos do Node, script e JSON, o usuário autenticado, repetição de cinco minutos, retomada de execução perdida e opção para não iniciar nova instância com outra em execução. Guarde o log e os recibos em diretório restrito.
7. Para recuperar um Age, rode Age com a identidade em diretório isolado. Confirme os hashes do recibo, materialize o gzip e execute integrity_check e foreign_key_check. Examine esquema e informações financeiras antes de usar o resultado. Para restauração real siga DEPLOY.md e preserve o SQLite mais recente.

## Disponibilidade e custo

O computador desligado impede a execução. O pendrive ausente impede a segunda recuperação. A Discloud continua a alertar e preserva os originais. Com as duas mídias ligadas e a tarefa ativa não há assinatura adicional. A energia e o desgaste dos dispositivos dependem do uso.

Para continuidade com o computador desligado, use outro equipamento já disponível e sempre ligado, com dois volumes independentes acessíveis ao processo. Se a opção for contratar infraestrutura, uma referência é um worker Linux a partir de US$ 5/mês e dois armazenamentos independentes S3, R2 e B2. A aproximadamente 10 GB por destino, o armazenamento bruto custa menos de US$ 0,30/mês pelas tarifas publicadas em 09/12/2026, antes de franquias, operações, impostos e variação cambial. São necessários adaptadores e uma homologação separada para esses destinos. A decisão precisa aprovar os destinos, a conta do worker, o limite de gasto e a transferência exclusiva de arquivos Age.

Fontes de preços: [Amazon Lightsail](https://aws.amazon.com/lightsail/pricing/), [Cloudflare R2](https://developers.cloudflare.com/r2/pricing/), [reajuste do R2](https://developers.cloudflare.com/changelog/post/2026-12-08-r2-pricing-update/) e [Backblaze B2](https://www.backblaze.com/cloud-storage/pricing).
