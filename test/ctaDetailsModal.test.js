const assert = require('node:assert/strict');
const test = require('node:test');
const { ModalSubmitFields } = require('discord.js');
const { handleButton } = require('../src/interactions/buttons');
const { handleModal } = require('../src/interactions/modals');
const { handleSelect } = require('../src/interactions/selects');
const wizard = require('../src/modules/events/customEventWizard.service');
const rules = require('../src/modules/events/compositionRules');
const builds = require('../src/modules/events/sponsoredCtaBuilds.service');
const repo = require('../src/modules/events/events.repository');

const creatorId = 'caller';
const member = { id: creatorId, guild: { ownerId: creatorId } };

function interaction(customId, extra = {}) {
  return { customId, user: { id: creatorId }, member, ...extra };
}

function submitFields(modal, values) {
  return new ModalSubmitFields(modal.components.map((row) => ({
    components: row.components.map(({ custom_id, type, value }) => ({
      customId: custom_id, type, value: values[custom_id] ?? value ?? ''
    }))
  })));
}

async function submitCta(t, { origin, policy, dps }) {
  t.mock.method(rules, 'loadSnapshot', async (type) => rules.snapshot(type));
  t.mock.method(builds, 'loadCatalog', async () => []);
  const previous = {
    id: 42, title: 'CTA anterior', location: 'Portal', description: 'Descrição anterior',
    tank_slots: 1, healer_slots: 0, support_slots: 0, dps_slots: dps,
    loot_rules: 'Loot salvo', consumables: 'Poção salva', mount_requirement: 'Montaria salva',
    dps_policy: policy, slots: []
  };
  const showModal = (modal) => modal.toJSON();
  let basic;
  if (origin === 'new') {
    basic = await handleButton(interaction('event_create:new:custom:cta', { showModal }));
  } else if (origin === 'recent') {
    t.mock.method(repo, 'listRecentEventConfigurations', () => [previous]);
    t.mock.method(repo, 'getEventConfiguration', () => previous);
    basic = await handleButton(interaction('event_create:reuse:custom:cta', { showModal }));
    assert.match(basic.custom_id, /:reuse:42$/);
  } else {
    t.mock.method(repo, 'getSavedEventConfiguration', () => ({ ...previous }));
    basic = await handleSelect(interaction('event_saved:select:custom:cta', { values: ['42'], showModal }));
    assert.match(basic.custom_id, /:saved:42$/);
  }

  const policyMenu = await handleModal(interaction(basic.custom_id, {
    fields: submitFields(basic, {
      title: 'CTA de teste', scheduledTime: '09/12/2026 21:00 UTC', location: 'Portal',
      description: 'Requisitos', composition: `1,0,0,${dps}`
    }),
    reply: (payload) => payload
  }));
  const selectionId = policyMenu.components[0].components[0].toJSON().custom_id;
  const draftId = selectionId.split(':').at(-1);
  t.after(() => wizard.removeDraft(draftId, creatorId));

  const selection = await handleSelect(interaction(selectionId, {
    values: [policy], update: (payload) => payload
  }));
  const detailsId = selection.components[0].components[0].toJSON().custom_id;
  const details = await handleButton(interaction(detailsId, { showModal }));
  const input = details.components.flatMap((row) => row.components).find((field) => field.custom_id === 'dpsPool');
  const expected = dps > 0 && ['caller', 'limited', 'predefined', 'sheet_limited'].includes(policy);
  assert.equal(Boolean(input), expected);
  if (input) assert.equal(input.required, true);

  const poolText = '! Prisma: 2\n! Luvas Cravadas: 1';
  const fields = submitFields(details, {
    dpsPool: poolText, lootRules: 'Full loot split', consumables: 'T7', mount: '120%'
  });
  let next;
  const submit = interaction(details.custom_id, {
    fields,
    isFromMessage: () => true,
    deferUpdate: async () => { submit.deferred = true; },
    editReply: async (payload) => { next = payload; }
  });

  await handleModal(submit);

  assert.ok(next?.components?.length, 'normalmente avança para a composição visual');
  const draft = wizard.getDraft(draftId, creatorId);
  assert.equal(draft.dpsPolicy, policy);
  assert.equal(draft.lootRules, 'Full loot split');
  assert.equal(draft.consumables, 'T7');
  assert.equal(draft.mount, '120%');
  if (expected) {
    assert.equal(draft.dpsPool.find((weapon) => weapon.label === 'Prisma').maxQuantity, 2);
  } else if (dps === 0 || policy === 'role_free') {
    assert.deepEqual(draft.dpsPool, []);
  } else {
    assert.equal(draft.dpsPool.find((weapon) => weapon.label === 'Prisma').maxQuantity, dps);
  }
}

for (const origin of ['new', 'recent', 'saved']) {
  for (const policy of ['free', 'role_free', 'weapon_declared', 'caller', 'limited', 'predefined', 'sheet_limited']) {
    test(`modal CTA de loot e requisitos: ${origin}, ${policy}`, (t) => submitCta(t, { origin, policy, dps: 3 }));
  }
  test(`modal CTA de loot e requisitos: ${origin}, sem DPS`, (t) => submitCta(t, { origin, policy: 'caller', dps: 0 }));
}
