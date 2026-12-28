const { telegramRequest } = require("../telegram");

const ADMIN_HELP_TEXT = `🛡️ Guia administrativo

XP NO GRUPO

/darxp quantidade motivo — entrega uma recompensa de XP
/ajustarxp quantidade motivo — corrige o saldo de XP
/historico — mostra alterações manuais
/desfazerxp ID motivo — desfaz uma alteração manual
/comandosadm — abre este guia

📚 CATÁLOGO E ACERVO

/acervo10 — explore dez livros de uma vez, escolhendo uma estante específica ou sorteando entre todas as estantes disponíveis. Somente no privado.
/doaracervo <quantidade> — doe explorações respondendo à mensagem de outra pessoa.
/doaracervo <quantidade> @usuário — doe explorações mencionando o destinatário.
As doações são descontadas do saldo de quem doa.

/daracervos <quantidade> [motivo] — concessão administrativa de novas explorações ao responder a um usuário

/franquias — lista as franquias cadastradas
/criarfranquia — cadastra uma nova franquia
/excluirfranquia <número> — remove uma franquia dos sorteios (somente no privado)
/cartas — lista as cartas do catálogo (somente no privado)
/adicionarcarta — cadastra uma nova carta (somente no privado)
/excluircarta <número> — remove uma carta dos sorteios (somente no privado)
/editarcarta <número> — edita nome, texto ou imagem de uma carta (somente no privado)
/colecao — mostra as cartas que você já encontrou

No privado, owner e administradores globais também podem usar:
/daracervos <telegramId> <quantidade> [motivo]

Os comandos de catálogo são exclusivos do owner e administradores globais, exceto /colecao.`;

async function adminHelpCommand(message) { await telegramRequest("sendMessage", { chat_id: message.chat.id, text: ADMIN_HELP_TEXT }); }
module.exports = { ADMIN_HELP_TEXT, adminHelpCommand };
