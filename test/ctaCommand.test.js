const assert = require('node:assert/strict');
const test = require('node:test');

const ctaCommand = require('../src/commands/cta');

function slotLines() {
  return [
    'TANK 1: 🛡️ Incubus',
    'TANK 2: <:Hammer:123456789012345678> Martelo',
    'HEALER 1: 💚 Hallow',
    'HEALER 2: 💚 Fallen',
    'SUPORTE 1: ✨ Shadowcaller',
    'SUPORTE 2: ✨ Enigmatic',
    ...Array.from({ length: 14 }, (_, index) => `DPS ${index + 1}: ⚔️ Arma ${index + 1}`)
  ].join('\n');
}

test('!cta interpreta os 20 espaços em ordem com emoji Unicode e personalizado', () => {
  const slots = ctaCommand.parseCompositionLines(slotLines());

  assert.equal(slots.length, 20);
  assert.deepEqual(slots.slice(0, 3).map(({ role, index, value, emojiName, emojiId }) => ({
    role,
    index,
    value,
    emojiName,
    emojiId
  })), [
    { role: 'tank', index: 1, value: 'Incubus', emojiName: '🛡️', emojiId: null },
    { role: 'tank', index: 2, value: 'Martelo', emojiName: 'Hammer', emojiId: '123456789012345678' },
    { role: 'healer', index: 1, value: 'Hallow', emojiName: '💚', emojiId: null }
  ]);
  assert.equal(slots.at(-1).role, 'dps');
  assert.equal(slots.at(-1).index, 14);
});

test('!cta rejeita vaga duplicada, faltando ou sem emoji e arma', () => {
  const validLines = slotLines().split('\n');
  assert.throws(() => ctaCommand.parseCompositionLines([...validLines, validLines[0]].join('\n')), /duplicada/i);
  assert.throws(() => ctaCommand.parseCompositionLines(validLines.slice(1).join('\n')), /TANK 1/i);
  validLines[0] = 'TANK 1: Incubus';
  assert.throws(() => ctaCommand.parseCompositionLines(validLines.join('\n')), /emoji/i);
  validLines[0] = 'TANK 1: 🛡️';
  assert.throws(() => ctaCommand.parseCompositionLines(validLines.join('\n')), /nome da arma/i);
});

test('!cta converte início relativo em horário UTC e rejeita duração inválida ou data passada', () => {
  const now = new Date('2026-12-11T08:00:00.000Z');

  assert.equal(ctaCommand.resolveStartTime('2h', now), '11/12/2026 10:00 UTC');
  assert.equal(ctaCommand.resolveStartTime('30m', now), '11/12/2026 08:30 UTC');
  assert.throws(() => ctaCommand.resolveStartTime('0m', now), /maior que zero/i);
  assert.throws(() => ctaCommand.resolveStartTime('07:00', now), /futuro/i);
});
