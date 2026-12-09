const { findWeapon } = require('./weaponCatalog');

const mode = 'group_preset';
const weapons = {
  hammer: ['Martelo de uma mão', 'tank', 'T4_MAIN_HAMMER'],
  incubus: ['Incubus', 'tank', 'T4_MAIN_MACE_HELL', 'incubus'],
  realm: ['Quebra Reinos', 'tank', 'T4_2H_AXE_AVALON', 'quebra_reinos'],
  heavy: ['Maça Pesada', 'tank', 'T4_2H_MACE'],
  fallen: ['Corrompido', 'healer', 'T4_2H_HOLYSTAFF_HELL', 'corrompido_healer_da_party'],
  blight: ['Pustulento', 'healer', 'T4_2H_NATURESTAFF_HELL'],
  iron: ['Raiz Férrea', 'healer', 'T4_MAIN_NATURESTAFF_AVALON', 'raiz_ferrea'],
  shadow: ['Chama Sombra', 'support', 'T4_MAIN_CURSEDSTAFF_AVALON', 'chama_sombria'],
  enigmatic: ['Enigmático', 'support', 'T4_2H_ENIGMATICSTAFF', 'enigmatico'],
  prism: ['Prisma', 'dps', 'T4_2H_ICECRYSTAL_UNDEAD', 'prisma'],
  badon: ['Badon', 'dps', 'T4_2H_BOW_KEEPER'],
  blazing: ['Fulgurante', 'dps', 'T4_2H_INFERNOSTAFF_MORGANA', 'fulgurante'],
  eagle: ['Águia', 'dps', 'T4_2H_SHAPESHIFTER_AVALON', 'aguia'],
  repeater: ['Repetidor', 'dps', 'T4_2H_REPEATINGCROSSBOW_UNDEAD', 'repetidor'],
  mist: ['Fura Brumas', 'dps', 'T4_2H_BOW_AVALON', 'fura_bruma']
};

const large = ['fallen', 'fallen', 'iron', 'shadow', 'enigmatic', 'badon', 'blazing', 'eagle', 'repeater',
  ...Array(8).fill('mist')];
const presets = {
  5: ['incubus', 'fallen', 'shadow', 'prism', 'badon'],
  7: ['incubus', 'fallen', 'shadow', 'prism', 'badon', 'blazing', 'eagle'],
  8: ['incubus', 'fallen', 'blight', 'shadow', 'prism', 'badon', 'blazing', 'eagle'],
  10: ['hammer', 'incubus', 'fallen', 'iron', 'shadow', 'enigmatic', 'prism', 'badon', 'blazing', 'eagle'],
  11: ['hammer', 'incubus', 'heavy', 'fallen', 'iron', 'shadow', 'enigmatic', 'prism', 'badon', 'blazing', 'eagle'],
  20: ['hammer', 'incubus', 'realm', ...large],
  21: ['hammer', 'incubus', 'realm', 'heavy', ...large]
};

function presetSlots(size, emojiFor = () => null) {
  if (!Object.hasOwn(presets, size)) throw new Error('Escolha um dos tamanhos disponíveis.');
  const counts = { tank: 0, healer: 0, support: 0, dps: 0 };
  return presets[size].map((key) => {
    const [value, role, itemId, emojiKey] = weapons[key];
    const weapon = findWeapon(itemId);
    if (!weapon) throw new Error(`Arma ausente do catálogo: ${itemId}`);
    const emoji = emojiFor(emojiKey, weapon, value);
    return { value, role, index: ++counts[role], buildKey: weapon.key, emojiId: emoji?.id, emojiName: emoji?.name };
  });
}

function groups(slots, participants = []) {
  const byWeapon = new Map();
  const occupied = new Map(participants.filter((p) => !p.is_spectator && !p.is_paused)
    .map((p) => [`${p.role}:${p.custom_slot_index}`, p.discord_id]));
  for (const slot of slots) {
    const group = byWeapon.get(slot.build_key) || { slot, capacity: 0, occupants: [] };
    group.capacity++;
    const user = occupied.get(`${slot.role}:${slot.slot_index}`);
    if (user) group.occupants.push(user);
    byWeapon.set(slot.build_key, group);
  }
  return [...byWeapon.values()];
}

function occupancy({ slot, capacity, occupants }) {
  return `${slot.slot_label} · ${occupants.length}/${capacity}`;
}

function scheduleFromInput(input, now = new Date()) {
  const text = input.trim();
  const clock = /^(\d{1,2}):(\d{2})$/.exec(text);
  const result = new Date(now);
  if (clock && Number(clock[1]) < 24 && Number(clock[2]) < 60) {
    result.setUTCHours(Number(clock[1]), Number(clock[2]), 0, 0);
    if (result <= now) result.setUTCDate(result.getUTCDate() + 1);
  } else if (/^\d{2,3}$/.test(text) && Number(text) > 0) {
    result.setUTCMinutes(result.getUTCMinutes() + Number(text));
  } else {
    throw new Error('Use HH:mm em UTC (ex.: 20:30) ou dois ou três dígitos para minutos (ex.: 15 ou 120).');
  }
  const iso = result.toISOString();
  const [year, month, day] = iso.slice(0, 10).split('-');
  const time = result.getUTCSeconds() === 0 ? iso.slice(11, 16) : iso.slice(11, 19);
  return `${day}/${month}/${year} ${time} UTC`;
}

module.exports = { weapons, mode, sizes: Object.keys(presets), presetSlots, groups, occupancy, scheduleFromInput };
