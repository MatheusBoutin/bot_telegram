const { Op } = require("sequelize");
const { sequelize } = require("../database/models");
const { DartDrawBatch } = require("../database/models/DartOperations");
const { drawCharacters, findOrCreateLockedPlayer, getDartDay, refreshPlayerForDay } = require("./dartGameService");
const { registerObtainedCharacter } = require("./dartCollectionService");

const BATCH_SIZE = 10;
const insufficientBatchText = (balance) =>
  `📚 Você precisa de 10 explorações para utilizar o /acervo10.\n\nExplorações disponíveis: ${balance}\nFaltam: ${BATCH_SIZE - balance}`;

async function prepareBatch(id, userId, franchise) {
  return sequelize.transaction(async (transaction) => {
    const today = getDartDay();
    const player = await findOrCreateLockedPlayer(userId, transaction, today);
    if (await DartDrawBatch.findByPk(id, { transaction })) return { status: "duplicate" };
    refreshPlayerForDay(player, today);
    if (player.dartsAvailable < BATCH_SIZE) {
      await player.save({ transaction });
      return { status: "insufficient", balance: player.dartsAvailable };
    }
    const cards = await drawCharacters(franchise, BATCH_SIZE, transaction);
    if (!cards.length) {
      await player.save({ transaction });
      return { status: "empty" };
    }
    player.dartsAvailable -= BATCH_SIZE;
    player.dartsReserved += BATCH_SIZE;
    await player.save({ transaction });
    await DartDrawBatch.create({
      id, userId, characterIds: cards.map((card) => card.id), status: "prepared",
    }, { transaction });
    return { status: "prepared", cards };
  });
}

async function startBatchDelivery(id) {
  const [changed] = await DartDrawBatch.update(
    { status: "sending" }, { where: { id, status: "prepared" } },
  );
  return changed === 1;
}

async function recordBatchDelivery(id, delivery) {
  await DartDrawBatch.update({ status: "observed", delivery }, { where: { id, status: "sending" } });
}

async function settleBatch(id) {
  return sequelize.transaction(async (transaction) => {
    const batch = await DartDrawBatch.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!batch || !["prepared", "observed"].includes(batch.status)) return null;
    const delivery = batch.delivery || [];
    const today = getDartDay();
    const player = await findOrCreateLockedPlayer(batch.userId, transaction, today);
    const refunded = BATCH_SIZE - delivery.length;
    player.dartsReserved -= BATCH_SIZE;
    player.dartsAvailable += refunded;
    refreshPlayerForDay(player, today);
    let newCards = 0;
    for (const { index } of delivery) {
      const entry = await registerObtainedCharacter({
        userId: batch.userId, characterId: batch.characterIds[index], transaction,
      });
      if (entry.quantity === 1) newCards += 1;
    }
    await player.save({ transaction });
    await batch.update({ status: "settled" }, { transaction });
    return { delivered: delivery.length, refunded, newCards, balance: player.dartsAvailable };
  });
}

async function recoverBatches(onError) {
  const batches = await DartDrawBatch.findAll({
    where: { status: { [Op.in]: ["prepared", "observed"] } }, attributes: ["id"],
  });
  for (const { id } of batches) {
    try {
      await settleBatch(id);
    } catch (error) {
      onError(id, error);
    }
  }
}

module.exports = {
  BATCH_SIZE, insufficientBatchText, prepareBatch, startBatchDelivery,
  recordBatchDelivery, settleBatch, recoverBatches,
};
