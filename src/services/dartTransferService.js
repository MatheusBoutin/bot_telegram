const { sequelize, User } = require("../database/models");
const { DartTransfer } = require("../database/models/DartOperations");
const { DART_GAME_SESSION_DURATION_MS, MAX_DART_BALANCE } = require("../config/dartGameConfig");
const { getDartDay, findOrCreateLockedPlayer, refreshPlayerForDay } = require("./dartGameService");

class TransferRejected extends Error {}

function parseTransferAmount(text) {
  if (!/^\d+$/.test(text || "")) return null;
  const amount = Number(text);
  return Number.isInteger(amount) && amount > 0 && amount <= MAX_DART_BALANCE ? amount : null;
}

async function proposeTransfer({ chatId, messageId, donorId, recipientId, amount }) {
  const idempotencyKey = `${chatId}:${messageId}`;
  const [transfer] = await DartTransfer.findOrCreate({
    where: { idempotencyKey },
    defaults: {
      chatId: String(chatId), donorId, recipientId, amount,
      expiresAt: new Date(Date.now() + DART_GAME_SESSION_DURATION_MS),
    },
  });
  return transfer;
}

async function resolveTransfer({ id, actorTelegramId, chatId, cancel }) {
  return sequelize.transaction(async (transaction) => {
    const transfer = await DartTransfer.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!transfer || String(transfer.chatId) !== String(chatId)) return { status: "unavailable" };
    const donor = await User.findByPk(transfer.donorId, { transaction });
    if (String(donor?.telegramId) !== String(actorTelegramId)) return { status: "forbidden" };
    if (transfer.status !== "pending" || transfer.expiresAt <= new Date()) return { status: "unavailable" };
    if (cancel) {
      await transfer.update({ status: "cancelled" }, { transaction });
      return { status: "cancelled" };
    }

    const { donorId, recipientId, amount } = transfer;
    const recipient = await User.findByPk(recipientId, { transaction });
    const ids = [donorId, recipientId].sort((first, second) => first - second);
    const players = new Map();
    for (const userId of ids) {
      players.set(userId, await findOrCreateLockedPlayer(userId, transaction));
    }
    const now = new Date();
    if (transfer.expiresAt <= now) throw new TransferRejected("unavailable");
    const today = getDartDay(now);
    const payer = players.get(donorId);
    const payee = players.get(recipientId);
    refreshPlayerForDay(payer, today);
    refreshPlayerForDay(payee, today);
    if (payer.dartsAvailable < amount) throw new TransferRejected("insufficient");
    if (payee.dartsAvailable + payee.dartsReserved + amount > MAX_DART_BALANCE) throw new TransferRejected("overflow");
    payer.dartsAvailable -= amount;
    payee.dartsAvailable += amount;
    for (const player of players.values()) await player.save({ transaction });
    await transfer.update({ status: "completed", transferredAt: now }, { transaction });
    return {
      status: "completed", donor, recipient, amount,
      donorBalance: payer.dartsAvailable, recipientBalance: payee.dartsAvailable,
    };
  }).catch((error) => {
    if (error instanceof TransferRejected) return { status: error.message };
    throw error;
  });
}

module.exports = { parseTransferAmount, proposeTransfer, resolveTransfer };
