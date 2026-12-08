# Eventos V2 · Revisão final

## Entregas

| Incremento | Referência | Comportamento |
| --- | --- | --- |
| 1 | `cdfcf4c` | Criação rápida no Discord com último evento compatível ou modelo salvo, prévia, UTC e horário local. A migração 94 reserva a publicação de forma persistente. |
| 2 | `351d04a` | Favoritos compartilhados entre Discord e site. O painel do Discord mostra a prévia do favorito sugerido. Publicar leva de duas a quatro interações. Editar e duplicar modelos usa o armazenamento existente. |
| 3 | `ce9be3a` | Criação expressa no site, com prévia responsiva e ajustes no rascunho. A mesma ocorrência confirmada nas duas interfaces gera um único evento. A revisão do SQLite impede sobrescrita por um formulário antigo. |
| 4 | Commit deste relatório | Série semanal com múltiplos dias e horários, prévia das ocorrências, rascunhos persistentes, confirmação, edição individual e suspensão. Discord e site usam a mesma série e revisão. |

## Comportamento operacional

- A série copia um modelo público de composição visual compatível ao criar o rascunho. Alterações posteriores do modelo preservam a configuração copiada para a série.
- O calendário é UTC, com início e fim inclusivos, até 12 semanas, quatro horários por dia e 40 ocorrências por programação. A prévia também mostra o fuso local. Mudanças sazonais de fuso alteram a hora local exibida e preservam a hora UTC.
- A confirmação autoriza anúncios nas 24 horas anteriores ao evento. O bot verifica ao iniciar e a cada minuto, com até seis itens por ciclo. Datas ultrapassadas sem tentativa aparecem como expiradas. Editar a regra inteira devolve a programação futura ao rascunho. Editar uma ocorrência ativa pede nova confirmação só para aquela data. Cancelamentos individuais são preservados ao rever a regra.
- Suspender impede novas reservas de publicação da série. Ocorrências já anunciadas seguem os controles individuais existentes no Discord e, quando aplicável, no painel da staff. A série preserva inscrições, salas, eventos concluídos e lançamentos financeiros. Um envio já reservado na hora da suspensão pode terminar ou ser reconciliado.
- A migração 97 acrescenta as tabelas de séries e ocorrências. A reserva da migração 94 e a proteção do transporte do Discord continuam ativas. Falhas anteriores à reserva têm nova tentativa com espera progressiva de até uma hora. Um envio incerto é verificado nas 100 mensagens mais recentes do canal, até 24 horas após a ocorrência. Caso o sistema não localize a mensagem, o status permanece em verificação para análise operacional.

## Revisão da candidata

1. Conferir o diff a partir de `6ca31c7` e a sequência das migrações 94 a 97.
2. Executar CI e gerar o artefato quando a candidata for autorizada a seguir para revisão remota.
3. Em homologação autorizada, verificar Gateway, permissões, envio, suspensão e recuperação de uma série sintética. Conferir modelo e fórum de builds.
4. Antes de publicação futura, validar backup e rollback em isolamento com o esquema 97 e o SQLite mais recente. Registrar séries ativas, horários e envios em verificação antes de qualquer troca de runtime.

## Evidências locais

- WSL2 Linux x64 com Node 22.23.5. Instalação estrita, 191 testes aprovados, 237 arquivos aprovados na checagem de sintaxe e verificação de arquivos rastreados aprovada.
- Playwright em Edge com viewport móvel de 390 px. A demonstração gerou oito rascunhos com UTC e fuso local, manteve todos sem anúncio antes da confirmação e preservou as duas ocorrências publicadas ao suspender as outras seis.
- Os testes usam SQLite sintético, Discord simulado e relógio controlado. Consulte [REGRESSION_TESTS.md](REGRESSION_TESTS.md).
