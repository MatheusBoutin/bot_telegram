const telegram = require("../telegram");
const { randomUUID } = require("node:crypto");
const { BATCH_SIZE } = require("../services/dartDrawBatchService");
const game = require("../services/dartGameService");
const { saveDartGameSession, getDartGameSession, isBatchRunning } = require("../services/dartGameSessionService");
const { getBotPrivateUrl } = require("../services/botIdentityService");

const PRIVATE_ONLY_TEXT = "O /acervo funciona somente no privado para não gerar spam no grupo.";

function buildFranchiseKeyboard(playableFranchises) {
  const rows = [];
  for (let index = 0; index < playableFranchises.length; index += 2) {
    rows.push(playableFranchises.slice(index, index + 2).map(({ franchise }) => ({
      text: franchise.name, callback_data: `darts:play:${franchise.id}`,
    })));
  }
  return { inline_keyboard: rows };
}

function batchModeMenu(balance, batchId) {
  return {
    text: `📚 Acervo Literary\n\nAlgumas histórias só se revelam a quem abre o livro certo.\n\n📖 Explorações disponíveis: ${balance}\n\nEscolha como deseja explorar:`,
    reply_markup: {
      inline_keyboard: [
        [{ text: "📚 10 livros de uma estante", callback_data: `darts:shelves:${batchId}` }],
        [{ text: "🎲 10 livros de estantes aleatórias", callback_data: `darts:random:${batchId}` }],
      ],
    },
  };
}

async function acervoCommand(message, user, count = 1) {
  const chatId = message.chat.id;
  if (message.chat.type !== "private") return privateOnlyAcervoNotice(message);
  const busy = () => isBatchRunning(user.id) || getDartGameSession(chatId, user.id)?.stage === "processing";
  const informBusy = () => telegram.telegramRequest("sendMessage", { chat_id: chatId, text: "A exploração já está em andamento." });
  if (busy()) return informBusy();
  const player = await game.getDartPlayer(user);
  if (count === BATCH_SIZE) {
    if (busy()) return informBusy();
    const batchId = randomUUID();
    saveDartGameSession(chatId, user.id, { stage: "batch_modes", batchId });
    return telegram.telegramRequest("sendMessage", { chat_id: chatId, ...batchModeMenu(player.dartsAvailable, batchId) });
  }
  if (player.dartsAvailable <= 0) {
    await telegram.telegramRequest("sendMessage", { chat_id: message.chat.id, text: `📚 Você não possui explorações disponíveis.\n\nNovas explorações: ${game.getRenewalCountdown()}` });
    return;
  }
  const playableFranchises = await game.getPlayableFranchises();
  if (busy()) return informBusy();
  if (playableFranchises.length === 0) {
    await telegram.telegramRequest("sendMessage", {
      chat_id: message.chat.id,
      text: "Ainda não há cartas disponíveis no acervo.\n\nPeça a um administrador global para cadastrar o catálogo.",
    });
    return;
  }
  saveDartGameSession(message.chat.id, user.id, {
    stage: "ready",
    franchiseIds: playableFranchises.map(({ franchise }) => franchise.id),
  });
  await telegram.telegramRequest("sendMessage", {
    chat_id: message.chat.id,
    text: `📚 Acervo Literary\n\nAlgumas histórias só se revelam a quem abre o livro certo.\n\n📖 Explorações disponíveis: ${player.dartsAvailable}\n\nEscolha uma estante:`,
    reply_markup: buildFranchiseKeyboard(playableFranchises),
  });
}

async function privateOnlyAcervoNotice(message, overrides = {}) {
  const request = overrides.telegramRequest || telegram.telegramRequest;
  const resolvePrivateUrl = overrides.getBotPrivateUrl || getBotPrivateUrl;
  let privateUrl = null;
  try {
    privateUrl = await resolvePrivateUrl();
  } catch {
    // O aviso ainda é útil quando não é possível consultar a identidade do bot.
  }

  await request("sendMessage", {
    chat_id: message.chat.id,
    text: PRIVATE_ONLY_TEXT,
    ...(privateUrl
      ? {
          reply_markup: {
            inline_keyboard: [[{ text: "Abrir o acervo", url: privateUrl }]],
          },
        }
      : {}),
  });
}

const dartsCommand = acervoCommand;
module.exports = {
  acervoCommand,
  dartsCommand,
  privateOnlyAcervoNotice,
  buildFranchiseKeyboard,
  batchModeMenu,
  PRIVATE_ONLY_TEXT,
};
