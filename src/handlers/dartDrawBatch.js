const { DART_RARITY_LABELS, DART_RARITY_EMOJIS } = require("../config/dartConfig");
const { BATCH_SIZE, insufficientBatchText } = require("../services/dartDrawBatchService");

function albumMedia(draws) {
  return draws.map(({ card, shelf }, index) => ({
    type: "photo",
    media: card.imageFileId,
    caption: `🎴 ${index + 1}/${BATCH_SIZE} · ${card.name}\n📚 ${shelf.name}\n${DART_RARITY_EMOJIS[card.rarity]} ${DART_RARITY_LABELS[card.rarity]}\n\n${card.description}`.slice(0, 1024).toWellFormed(),
  }));
}

function shelfDistribution(draws, delivery) {
  const counts = new Map();
  for (const { index } of delivery) {
    const { shelf } = draws[index];
    if (!counts.has(shelf.id)) counts.set(shelf.id, { name: shelf.name, count: 0 });
    counts.get(shelf.id).count += 1;
  }
  return [...counts.values()].map(({ name, count }) => `📚 ${name}: ${count}`).join("\n");
}

function albumDelivery(messages, media, chatId) {
  if (!Array.isArray(messages) || !messages.length || messages.length > media.length) return null;
  const delivery = messages.map((message, index) => ({
    index: messages.length === media.length ? index : media.findIndex(({ caption }) => caption === message?.caption),
    messageId: message?.message_id,
  }));
  if (messages.some((message) => String(message?.chat?.id) !== String(chatId))
      || delivery.some(({ index, messageId }) => index < 0 || !Number.isSafeInteger(messageId) || messageId <= 0)
      || new Set(delivery.map(({ index }) => index)).size !== delivery.length
      || new Set(delivery.map(({ messageId }) => messageId)).size !== delivery.length) return null;
  return delivery;
}

async function revealBatch({ deps, id, userId, chatId, franchiseId, call, notify }) {
  const random = franchiseId === null;
  const result = await deps.prepareBatch(id, userId, franchiseId);
  if (result.status === "duplicate") return;
  if (result.status === "insufficient") return notify(insufficientBatchText(result.balance));
  if (result.status === "empty") {
    return notify(random ? "Ainda não há cartas disponíveis no acervo." : "Esta estante ficou sem cartas disponíveis.");
  }

  const media = albumMedia(result.draws);
  if (deps.bookAnimation) {
    await call("sendAnimation", { chat_id: chatId, animation: deps.bookAnimation }, "animation", true);
  } else {
    await notify("📖");
  }
  await deps.delay(deps.cardRevealDelayMs);
  if (!await deps.startBatchDelivery(id)) return;

  let delivery;
  try {
    delivery = albumDelivery(await call("sendMediaGroup", { chat_id: chatId, media }, "album"), media, chatId);
  } catch (error) {
    if (error.telegramRejected) delivery = [];
  }
  if (!delivery) {
    return notify(`O Telegram não confirmou a entrega do álbum. Referência: ${id}.`);
  }

  // Retry only database writes. A successful album request must never be sent again.
  let settled;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await deps.recordBatchDelivery(id, delivery);
      settled = await deps.settleBatch(id);
      break;
    } catch (error) {
      if (attempt === 2) throw error;
    }
  }
  if (!settled) return;
  const { delivered, refunded, newCards, balance } = settled;
  if (!delivered) return notify(`O álbum não pôde ser entregue. ${refunded} explorações foram devolvidas.\n\nExplorações restantes: ${balance}`);
  const refundNotice = refunded ? `\nExplorações devolvidas: ${refunded}` : "";
  const distribution = random ? `\n\nEstantes exploradas:\n${shelfDistribution(result.draws, delivery)}\n` : "";
  return notify(`📚 Exploração concluída!\n\n🎴 Cartas encontradas: ${delivered}${distribution}\n✨ Novas cartas: ${newCards}\n🔁 Cartas repetidas: ${delivered - newCards}${refundNotice}\n\n📖 Explorações restantes: ${balance}`);
}

module.exports = { revealBatch };
