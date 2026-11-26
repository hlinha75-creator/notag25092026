const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'notag-missions-test-'));
process.env.NODE_ENV = 'test';
process.env.DATABASE_PATH = path.join(tempRoot, 'missions.sqlite');
process.env.MISSION_AUTHOR_IDS = 'creator-1';

const { getDatabase } = require('../src/database/connection');
const { migrate } = require('../src/database/migrate');
const repo = require('../src/modules/missions/missions.repository');
const {
  handleMissionMessage,
  handleButton,
  handleEditModal,
  isAuthorizedCreator,
  missionPayload,
  parseMissionContent,
  processDueReminders,
  reconcileMissionMessages,
  repairMissingMissionImages
} = require('../src/modules/missions/missions.service');

migrate();

test.after(() => {
  getDatabase().close();
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

test('interpreta titulo, objetivo e descricao removendo a mencao do bot', () => {
  assert.deepEqual(
    parseMissionContent('<@999>\nLevar recurso refinado\nEntregar na HO de Loch\n2x 999 tabua 4.0\n2x 999 barra 4.0', '999'),
    {
      title: 'Levar recurso refinado',
      objective: 'Entregar na HO de Loch',
      description: '2x 999 tabua 4.0\n2x 999 barra 4.0'
    }
  );
  assert.throws(() => parseMissionContent('<@999>\nSo um titulo', '999'), /3 partes/);
});

test('autoriza exclusivamente as contas configuradas por ID', () => {
  assert.equal(isAuthorizedCreator({
    author: { id: 'creator-1', username: 'qualquer' },
    member: null
  }), true);
  assert.equal(isAuthorizedCreator({
    author: { id: 'creator-2', username: 'outro', globalName: null },
    member: { displayName: '!Galinha (staff)', nickname: '!Galinha (staff)' }
  }), false);
});

test('publica a missao antes de apagar a mensagem original', async () => {
  const calls = [];
  const message = {
    id: 'source-1',
    guildId: 'guild-1',
    channelId: '1529155887120519179',
    content: '<@999>\nComprar materiais\nAbastecer a guilda\n2 packs de barra',
    guild: { id: 'guild-1' },
    author: { id: 'creator-1', username: 'Tmaiusculo', bot: false },
    member: { displayName: 'Tmaiusculo' },
    client: { user: { id: '999' } },
    mentions: { users: { has: (id) => id === '999' } },
    attachments: new Map([['image-1', {
      name: 'prova da carga.png',
      url: 'https://cdn.discord.test/prova-da-carga.png',
      contentType: 'image/png'
    }]]),
    channel: {
      async send(payload) {
        calls.push(['send', payload]);
        return { id: 'publication-1' };
      }
    },
    async delete() { calls.push(['delete']); },
    async reply() { throw new Error('nao deveria responder'); }
  };

  assert.equal(await handleMissionMessage(message), true);
  assert.deepEqual(calls.map(([name]) => name), ['send', 'delete']);
  const saved = repo.getMissionBySourceMessage('source-1');
  assert.equal(saved.message_id, 'publication-1');
  assert.equal(saved.status, 'available');
  assert.equal(saved.image_attachment_name, 'missao-1-prova-da-carga.png');
  assert.equal(calls[0][1].files.length, 1);
  assert.equal(calls[0][1].embeds[0].data.image.url, 'attachment://missao-1-prova-da-carga.png');
  assert.equal(missionPayload(saved).components[0].components[0].data.custom_id, `mission:claim:${saved.id}`);
});

test('reaproveita a imagem da tentativa anterior corrigida pelo mesmo autor', async () => {
  const sent = [];
  const previous = {
    id: 'source-image-attempt',
    content: '<@999>\nTransportar\nLevar de Lym para Mart',
    createdTimestamp: 1_000,
    author: { id: 'creator-1' },
    mentions: { users: { has: (id) => id === '999' } },
    attachments: new Map([['image-previous', {
      name: 'recursos.png',
      url: 'https://cdn.discord.test/recursos.png',
      contentType: 'image/png'
    }]])
  };
  const message = {
    id: 'source-corrected',
    guildId: 'guild-1',
    channelId: '1529155887120519179',
    content: '<@999>\nTransportar\nLevar de Lym para Mart\nO que esta na imagem',
    createdTimestamp: 21_000,
    guild: { id: 'guild-1' },
    author: { id: 'creator-1', username: 'Tmaiusculo', bot: false },
    member: { displayName: 'Tmaiusculo' },
    client: { user: { id: '999' } },
    mentions: { users: { has: (id) => id === '999' } },
    attachments: new Map(),
    channel: {
      messages: { async fetch() { return new Map([[previous.id, previous]]); } },
      async send(payload) { sent.push(payload); return { id: 'publication-corrected' }; }
    },
    async delete() {},
    async reply() { throw new Error('nao deveria responder'); }
  };

  assert.equal(await handleMissionMessage(message), true);
  assert.equal(sent[0].files.length, 1);
  assert.equal(sent[0].embeds[0].data.image.url, 'attachment://missao-1-recursos.png');
  assert.equal(repo.getMissionBySourceMessage('source-corrected').image_attachment_name, 'missao-1-recursos.png');
});

test('somente um membro consegue resgatar e o responsavel pode liberar', () => {
  const mission = repo.createMission({
    guildId: 'guild-1', channelId: 'channel-1', sourceMessageId: 'source-lock', creatorId: 'creator-1',
    title: 'Missao concorrente', objective: 'Evitar duplicidade', description: 'Fazer uma vez'
  });
  const first = repo.claimMission({
    id: mission.id,
    assigneeId: 'member-1',
    claimedAt: '2026-08-21T10:00:00.000Z',
    reminderDueAt: '2026-08-21T22:00:00.000Z'
  });
  const second = repo.claimMission({
    id: mission.id,
    assigneeId: 'member-2',
    claimedAt: '2026-08-21T10:00:01.000Z',
    reminderDueAt: '2026-08-21T22:00:01.000Z'
  });
  assert.equal(first.changed, true);
  assert.equal(second.changed, false);
  assert.equal(second.mission.assignee_id, 'member-1');
  assert.equal(repo.releaseMission({ id: mission.id, assigneeId: 'member-2' }).changed, false);
  assert.equal(repo.releaseMission({ id: mission.id, assigneeId: 'member-1' }).changed, true);
  assert.equal(repo.getMission(mission.id).status, 'available');
});

test('envia uma unica pergunta apos o prazo de 12 horas', async () => {
  const mission = repo.createMission({
    guildId: 'guild-1', channelId: 'channel-reminder', sourceMessageId: 'source-reminder', creatorId: 'creator-1',
    title: 'Transportar recursos', objective: 'Levar para Loch', description: 'Uma carga'
  });
  repo.attachPublishedMessage(mission.id, 'publication-reminder');
  repo.claimMission({
    id: mission.id,
    assigneeId: 'member-reminder',
    claimedAt: '2026-08-20T10:00:00.000Z',
    reminderDueAt: '2026-08-20T22:00:00.000Z'
  });
  const sent = [];
  const client = {
    channels: {
      async fetch(id) {
        assert.equal(id, 'channel-reminder');
        return { isTextBased: () => true, async send(payload) { sent.push(payload); } };
      }
    }
  };

  assert.deepEqual(await processDueReminders(client, new Date('2026-08-21T00:00:00.000Z')), { checked: 1, sent: 1 });
  assert.deepEqual(await processDueReminders(client, new Date('2026-08-21T00:01:00.000Z')), { checked: 0, sent: 0 });
  assert.equal(sent.length, 1);
  assert.match(sent[0].content, /voce concluiu/);
  assert.equal(sent[0].components[0].components.length, 3);
});

test('recupera a imagem da tentativa anterior para uma missao ja publicada', async () => {
  for (const row of repo.listMissionsWithoutImage()) repo.setMissionImage(row.id, 'imagem-ja-tratada.png');
  const mission = repo.createMission({
    guildId: 'guild-1', channelId: 'channel-repair', sourceMessageId: 'source-repair', creatorId: 'creator-1',
    title: 'Transportar', objective: 'Levar para Martlock', description: 'O que esta na imagem'
  });
  repo.attachPublishedMessage(mission.id, 'publication-repair');
  const missionTime = new Date(`${mission.created_at.replace(' ', 'T')}Z`).getTime();
  const source = {
    author: { id: 'creator-1' },
    content: '<@999>\nTransportar\nLevar para Martlock',
    createdTimestamp: missionTime - 20_000,
    mentions: { users: { has: (id) => id === '999' } },
    attachments: new Map([['repair-image', {
      name: 'carga.png', url: 'https://cdn.discord.test/carga.png', contentType: 'image/png'
    }]])
  };
  const edits = [];
  const publication = { async edit(payload) { edits.push(payload); } };
  const channel = {
    isTextBased: () => true,
    messages: {
      async fetch(argument) {
        return typeof argument === 'string' ? publication : new Map([['source-attempt-repair', source]]);
      }
    }
  };
  const client = { user: { id: '999' }, channels: { async fetch() { return channel; } } };

  assert.deepEqual(await repairMissingMissionImages(client), { checked: 1, repaired: 1 });
  assert.equal(edits[0].files.length, 1);
  assert.equal(edits[0].embeds[0].data.image.url, 'attachment://missao-1-carga.png');
  assert.equal(repo.getMission(mission.id).image_attachment_name, 'missao-1-carga.png');
});

test('cria um unico topico de duvidas e registra o link na missao', async () => {
  const mission = repo.createMission({
    guildId: 'guild-thread', channelId: 'channel-thread', sourceMessageId: 'source-thread', creatorId: 'creator-1',
    title: 'Craftar pocao', objective: 'Usar os ingredientes', description: 'Levar para Loch'
  });
  repo.attachPublishedMessage(mission.id, 'publication-thread');
  const threadMessages = [];
  const thread = {
    id: 'thread-mission',
    archived: false,
    members: { async add() {} },
    async send(payload) { threadMessages.push(payload); }
  };
  const publicationEdits = [];
  const publication = {
    thread: null,
    async startThread() { return thread; },
    async edit(payload) { publicationEdits.push(payload); }
  };
  const channel = {
    isTextBased: () => true,
    messages: { async fetch() { return publication; } }
  };
  const replies = [];
  const interaction = {
    customId: `mission:question:${mission.id}`,
    user: { id: 'member-question' },
    client: {
      user: { id: '999' },
      channels: { async fetch(id) { return id === 'channel-thread' ? channel : thread; } }
    },
    async deferReply() {},
    async editReply(payload) { replies.push(payload); }
  };

  await handleButton(interaction);
  assert.equal(repo.getMission(mission.id).thread_id, 'thread-mission');
  assert.equal(threadMessages.length, 1);
  assert.match(threadMessages[0].content, /creator-1/);
  assert.equal(publicationEdits.length, 1);
  assert.match(replies[0].content, /thread-mission/);
  const buttons = missionPayload(repo.getMission(mission.id)).components[0].components.map((button) => button.data.label);
  assert.deepEqual(buttons, ['Resgatar missao', 'Duvida', 'Editar missao']);
});

test('somente conta autorizada edita titulo, objetivo e descricao', async () => {
  const mission = repo.createMission({
    guildId: 'guild-edit', channelId: 'channel-edit', sourceMessageId: 'source-edit', creatorId: 'creator-1',
    title: 'Titulo antigo', objective: 'Objetivo antigo', description: 'Descricao antiga'
  });
  repo.attachPublishedMessage(mission.id, 'publication-edit');
  const edits = [];
  const publication = { async edit(payload) { edits.push(payload); } };
  const channel = { isTextBased: () => true, messages: { async fetch() { return publication; } } };
  const replies = [];
  const interaction = {
    customId: `mission:edit_submit:${mission.id}`,
    user: { id: 'creator-1' },
    fields: { getTextInputValue(id) { return { title: 'Titulo novo', objective: 'Objetivo novo', description: 'Descricao nova' }[id]; } },
    client: { channels: { async fetch() { return channel; } } },
    async deferReply() {},
    async editReply(payload) { replies.push(payload); }
  };

  await handleEditModal(interaction);
  const updated = repo.getMission(mission.id);
  assert.equal(updated.title, 'Titulo novo');
  assert.equal(updated.objective, 'Objetivo novo');
  assert.equal(updated.description, 'Descricao nova');
  assert.equal(edits.length, 1);
  assert.equal(replies[0], 'Missao atualizada com sucesso.');
});

test('republica missao removida e troca o ID sem manter anexo inexistente', async () => {
  getDatabase().prepare(`
    UPDATE guild_service_missions SET status = 'completed'
    WHERE status IN ('available', 'claimed')
  `).run();
  const mission = repo.createMission({
    guildId: 'guild-republish', channelId: 'channel-republish', sourceMessageId: 'source-republish',
    creatorId: 'creator-1', title: 'Missao removida', objective: 'Republicar',
    description: 'Sem referencia quebrada', imageAttachmentName: 'imagem-antiga.png'
  });
  repo.attachPublishedMessage(mission.id, 'publication-missing');

  const sent = [];
  const channel = {
    isTextBased: () => true,
    messages: {
      async fetch(messageId) {
        assert.equal(messageId, 'publication-missing');
        throw Object.assign(new Error('Unknown Message'), { code: 10008, status: 404 });
      }
    },
    async send(payload) {
      sent.push(payload);
      return { id: 'publication-recreated', async delete() {} };
    }
  };
  const client = { channels: { async fetch(channelId) {
    assert.equal(channelId, 'channel-republish');
    return channel;
  } } };

  assert.deepEqual(await reconcileMissionMessages(client), { checked: 1, updated: 1 });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].files, undefined);
  assert.equal(sent[0].embeds[0].data.image, undefined);
  const saved = repo.getMission(mission.id);
  assert.equal(saved.message_id, 'publication-recreated');
  assert.equal(saved.image_attachment_name, null);
});
