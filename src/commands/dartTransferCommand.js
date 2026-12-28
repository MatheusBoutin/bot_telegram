const { fn, col, where } = require("sequelize");
const { User } = require("../database/models");
const { telegramRequest, redactTelegramSecrets } = require("../telegram");
const { getCommandArguments } = require("../services/commandService");
const { getDartPlayer } = require("../services/dartGameService");
const { parseTransferAmount, proposeTransfer, resolveTransfer } = require("../services/dartTransferService");

const REPLY_GUIDANCE = "Não consegui confirmar o destinatário. Responda diretamente à mensagem dele.";
const USAGE = "Use /doaracervo <quantidade> respondendo à mensagem do destinatário, ou /doaracervo <quantidade> @usuário. Informe um inteiro positivo dentro do limite do banco.";
const findByTelegramId = (id) => User.findOne({ where: { telegramId: String(id) } });
const findByUsername = (username) => User.findAll({
  where: where(fn("lower", col("username")), username), limit: 2,
});

async function resolveRecipient(message, mention, deps) {
  const reply = message.reply_to_message;
  if (reply && (!reply.from || reply.from.is_bot || reply.sender_chat)) return null;
  if (!mention) return reply ? deps.findByTelegramId(reply.from.id) : null;

  const username = mention.slice(1).toLowerCase();
  const matches = await deps.findByUsername(username);
  if (matches.length !== 1) return null;
  const [candidate] = matches;
  const id = String(candidate.telegramId);
  if (reply && id !== String(reply.from.id)) return null;
  if (message.chat.type !== "private") {
    const member = await deps.request("getChatMember", { chat_id: message.chat.id, user_id: Number(id) }).catch(() => null);
    if (member?.user) {
      return !member.user.is_bot && String(member.user.id) === id && member.user.username?.toLowerCase() === username
        ? candidate : null;
    }
  }
  const chat = await deps.request("getChat", { chat_id: Number(id) }).catch(() => null);
  return chat?.type === "private" && !chat.is_bot && String(chat.id) === id && chat.username?.toLowerCase() === username
    ? candidate : null;
}

function createDartTransferHandlers(overrides = {}) {
  const deps = { request: telegramRequest, findByTelegramId, findByUsername, getDartPlayer, proposeTransfer, resolveTransfer, ...overrides };
  const send = (chatId, text, reply_markup) => deps.request("sendMessage", { chat_id: chatId, text, ...(reply_markup && { reply_markup }) });
  const bestEffort = (promise) => promise.catch((error) => console.warn("Notificação de doação:", redactTelegramSecrets(error)));

  async function dartTransferCommand(message, donor) {
    const args = getCommandArguments(message.text || message.caption);
    const [quantity, mention] = args;
    const amount = parseTransferAmount(quantity);
    const chatId = message.chat.id;
    if (!amount || args.length > 2 || (mention && !/^@[a-z\d_]{1,32}$/i.test(mention))) {
      return send(chatId, USAGE);
    }
    const recipient = await resolveRecipient(message, mention, deps);
    if (!recipient) return send(chatId, REPLY_GUIDANCE);
    if (recipient.id === donor.id) return send(chatId, "Você não pode doar explorações para si mesmo.");
    const { dartsAvailable: balance } = await deps.getDartPlayer(donor);
    if (balance < amount) return send(chatId, "Você não possui explorações suficientes para esta doação.");

    const proposal = await deps.proposeTransfer({ chatId, messageId: message.message_id, donorId: donor.id, recipientId: recipient.id, amount });
    if (proposal.status !== "pending" || proposal.expiresAt <= new Date()
        || proposal.donorId !== donor.id || proposal.recipientId !== recipient.id || proposal.amount !== amount) return;
    const keyboard = { inline_keyboard: [[
      { text: "✅ Confirmar doação", callback_data: `donate:yes:${proposal.id}` },
      { text: "❌ Cancelar", callback_data: `donate:no:${proposal.id}` },
    ]] };
    const prompt = `🎁 Confirmar doação de explorações?\n\nDestinatário: ${recipient.name}\nQuantidade: ${amount}`;
    const details = `${prompt}\n\nSeu saldo atual: ${balance}\nSeu saldo após a doação: ${balance - amount}`;
    const isPrivate = message.chat.type === "private";
    await send(chatId, isPrivate ? details : prompt, keyboard);
    if (!isPrivate) await bestEffort(send(donor.telegramId, details));
  }

  async function handleDartTransferCallback(query) {
    if (!query.data?.startsWith("donate:")) return false;
    const answer = (text) => bestEffort(deps.request("answerCallbackQuery", {
      callback_query_id: query.id, ...(text && { text, show_alert: true }),
    }));
    const match = /^donate:(yes|no):([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.exec(query.data);
    if (!match || !query.from || query.from.is_bot || !query.message?.chat) {
      await answer("Esta doação não está disponível.");
      return true;
    }
    const chat = query.message.chat;
    const result = await deps.resolveTransfer({
      id: match[2], actorTelegramId: query.from.id, chatId: chat.id, cancel: match[1] === "no",
    });
    const messages = {
      forbidden: "Somente o autor do comando pode usar estes botões.",
      unavailable: "Esta doação não está mais disponível.",
      insufficient: "Seu saldo atual é insuficiente para esta doação.",
      overflow: "O saldo do destinatário excederia o limite do banco.",
      cancelled: "Doação cancelada.",
    };
    await answer(messages[result.status]);
    if (["completed", "cancelled"].includes(result.status)) {
      await bestEffort(deps.request("editMessageReplyMarkup", {
        chat_id: chat.id, message_id: query.message.message_id, reply_markup: { inline_keyboard: [] },
      }));
    }
    if (result.status === "completed") {
      const { donor, recipient, amount, donorBalance, recipientBalance } = result;
      const donorText = `✅ Doação realizada com sucesso!\n\n🎁 Você doou ${amount} explorações para ${recipient.name}.\n\n📚 Seu saldo restante: ${donorBalance}`;
      const recipientText = `🎁 Você recebeu uma doação!\n\n${donor.name} enviou ${amount} explorações para você.\n\n📚 Seu novo saldo: ${recipientBalance}`;
      await Promise.all([
        ...(chat.type === "private" ? [] : [bestEffort(send(chat.id, "✅ Doação realizada com sucesso!"))]),
        bestEffort(send(donor.telegramId, donorText)),
        bestEffort(send(recipient.telegramId, recipientText)),
      ]);
    }
    return true;
  }

  return { dartTransferCommand, handleDartTransferCallback };
}

module.exports = { ...createDartTransferHandlers(), createDartTransferHandlers, resolveRecipient };
