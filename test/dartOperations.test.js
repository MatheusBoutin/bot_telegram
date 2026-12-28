const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { revealBatch } = require("../src/handlers/dartDrawBatch");
const { createDartGameCallbackHandler } = require("../src/handlers/dartGameCallbackHandler");
const { createDartTransferHandlers } = require("../src/commands/dartTransferCommand");
const { parseTransferAmount } = require("../src/services/dartTransferService");
const sessions = require("../src/services/dartGameSessionService");
const telegram = require("../src/telegram");
const game = require("../src/services/dartGameService");
const { acervoCommand } = require("../src/commands/dartsCommand");
const { BATCH_SIZE } = require("../src/services/dartDrawBatchService");

for (const scenario of ["success", "random", "partial", "rejected", "uncertain", "insufficient", "empty"]) {
  test(`álbum: ${scenario}`, async () => {
    const calls = [];
    const notices = [];
    const cards = Array.from({ length: 10 }, () => ({
      id: 1, imageFileId: "card", name: "Carta", rarity: "common", description: "Descrição",
    }));
    const random = ["random", "partial", "empty"].includes(scenario);
    const draws = cards.map((card, index) => ({
      card,
      shelf: random && index >= 4 ? { id: 2, name: "Outra estante" } : { id: 1, name: "Estante" },
    }));
    let observed;
    await revealBatch({
      id: "batch", userId: 1, chatId: 42, franchiseId: random ? null : 1,
      deps: {
        prepareBatch: async () => {
          if (scenario === "insufficient") return { status: "insufficient", balance: 7 };
          if (scenario === "empty") return { status: "empty" };
          return { status: "prepared", draws };
        },
        bookAnimation: "book",
        cardRevealDelayMs: 2000,
        delay: async (ms) => calls.push(ms),
        startBatchDelivery: async () => true,
        recordBatchDelivery: async (_id, delivery) => { observed = delivery; },
        settleBatch: async () => ({
          delivered: observed.length, refunded: 10 - observed.length,
          newCards: observed.length > 0 ? 1 : 0, balance: 200 - observed.length,
        }),
      },
      call: async (method, body) => {
        calls.push(method);
        if (method !== "sendMediaGroup") return;
        assert.equal(body.media.length, 10);
        body.media.forEach(({ caption }, index) => {
          assert.ok(caption.includes(`📚 ${draws[index].shelf.name}\n`));
          assert.match(caption, /Comum/);
        });
        if (scenario === "uncertain") throw new Error("timeout");
        if (scenario === "rejected") throw Object.assign(new Error("invalid media"), { telegramRejected: true });
        const messages = body.media.map(({ caption }, index) => ({
          caption, message_id: 10 + index, chat: { id: 42 },
        }));
        return scenario === "partial" ? [messages[2], messages[9]] : messages;
      },
      notify: async (text) => notices.push(text),
    });
    assert.equal(notices.length, 1);
    if (scenario === "insufficient" || scenario === "empty") {
      assert.deepEqual(calls, []);
      assert.match(notices[0], scenario === "insufficient" ? /Faltam: 3/ : /não há cartas disponíveis/);
      return;
    }
    assert.deepEqual(calls, ["sendAnimation", 2000, "sendMediaGroup"]);
    if (scenario === "success" || scenario === "random") {
      assert.equal(observed.length, 10);
      assert.match(notices[0], /Novas cartas: 1\n🔁 Cartas repetidas: 9/);
      if (random) assert.match(notices[0], /Estantes exploradas:\n📚 Estante: 4\n📚 Outra estante: 6/);
      else assert.doesNotMatch(notices[0], /Estantes exploradas/);
    } else if (scenario === "partial") {
      assert.deepEqual(observed.map(({ index }) => index), [2, 9]);
      assert.match(notices[0], /devolvidas: 8/);
      assert.match(notices[0], /Estantes exploradas:\n📚 Estante: 1\n📚 Outra estante: 1/);
    } else if (scenario === "rejected") {
      assert.deepEqual(observed, []);
      assert.match(notices[0], /10 explorações foram devolvidas/);
    } else {
      assert.equal(observed, undefined);
      assert.match(notices[0], /Referência: batch/);
    }
  });
}

test("menu de lote exibe os dois modos, volta sem débito e encaminha apenas a estante escolhida", async (t) => {
  const calls = [];
  const request = async (method, body) => { calls.push({ method, body }); return true; };
  t.mock.method(telegram, "telegramRequest", request);
  t.mock.method(game, "getDartPlayer", async () => ({ dartsAvailable: 7 }));
  const chat = { id: 88, type: "private" };
  const user = { id: 8 };
  const preparations = [];
  const handle = createDartGameCallbackHandler({
    telegramRequest: request,
    getOrCreateUser: async ({ from }) => ({ id: from.id === chat.id ? user.id : 9 }),
    getPlayableFranchises: async () => [
      { franchise: { id: 7, name: "Primeira" } },
      { franchise: { id: 8, name: "Segunda" } },
    ],
    prepareBatch: async (id, userId, franchiseId) => {
      preparations.push({ id, userId, franchiseId });
      return { status: "insufficient", balance: 7 };
    },
  });
  const buttonRows = () => calls.findLast(({ body }) => body.reply_markup)?.body.reply_markup.inline_keyboard;
  const click = (data, from = chat.id) => handle({
    id: String(calls.length), data, from: { id: from },
    message: { chat, message_id: 1 },
  });
  t.after(() => sessions.clearDartGameSession(chat.id, user.id));
  await acervoCommand({ chat }, user, BATCH_SIZE);
  assert.match(calls[0].body.text, /Explorações disponíveis: 7\n\nEscolha como deseja explorar:/);
  const [[specific], [random]] = buttonRows();
  assert.equal(specific.text, "📚 10 livros de uma estante");
  assert.equal(random.text, "🎲 10 livros de estantes aleatórias");
  await click(random.callback_data, 99);
  assert.equal(preparations.length, 0);
  await click(specific.callback_data);
  const [shelves, [back]] = buttonRows();
  assert.deepEqual(shelves.map(({ text }) => text), ["📚 Primeira", "📚 Segunda"]);
  assert.equal(back.text, "↩️ Voltar");
  await click(back.callback_data);
  assert.deepEqual(buttonRows(), [[specific], [random]]);
  await click(shelves[0].callback_data);
  assert.equal(preparations.length, 0);
  await click(specific.callback_data);
  await click(shelves[1].callback_data);
  assert.deepEqual(preparations.map(({ userId, franchiseId }) => [userId, franchiseId]), [[8, 8]]);
  assert.ok(calls.some(({ body }) => body.text?.includes("Faltam: 3")));

  await acervoCommand({ chat }, user, BATCH_SIZE);
  await click(buttonRows()[1][0].callback_data);
  assert.deepEqual(preparations.map(({ franchiseId }) => franchiseId), [8, null]);
});

test("callback de lote é privado e libera o dispatcher enquanto bloqueia cliques e sorteio individual", async () => {
  const batchId = randomUUID();
  const query = {
    id: "batch-click", data: `darts:open:7:${batchId}`, from: { id: 42 },
    message: { message_id: 1, chat: { id: 42, type: "private" } },
  };
  let release;
  const preparing = new Promise((resolve) => { release = resolve; });
  let preparations = 0;
  let identities = 0;
  const handler = createDartGameCallbackHandler({
    backgroundBatch: true,
    telegramRequest: async () => true,
    getOrCreateUser: async () => { identities += 1; return { id: 42 }; },
    prepareBatch: async () => { preparations += 1; return preparing; },
    consumeDart: async () => assert.fail("sorteio individual simultâneo"),
  });
  await handler({ ...query, message: { ...query.message, chat: { id: -42, type: "group" } } });
  assert.equal(identities, 0);
  sessions.saveDartGameSession(42, 42, { stage: "batch_shelves", franchiseIds: [7], batchId });
  await handler(query);
  assert.equal(sessions.isBatchRunning(42), true);
  try {
    await handler({ ...query, id: "second-click" });
    await handler({ ...query, id: "old-single-click", data: "darts:open:7" });
    assert.equal(preparations, 1);
  } finally {
    release({ status: "insufficient", balance: 7 });
    await sessions.drainBatches();
  }
  await handler({ ...query, id: "late-click" });
  assert.equal(preparations, 1);
});

test("quantidade de doação aceita somente inteiros positivos representáveis no banco", () => {
  for (const value of ["0", "-1", "1.5", "1e2", "2147483648", "Infinity", undefined]) {
    assert.equal(parseTransferAmount(value), null);
  }
  assert.equal(parseTransferAmount("190"), 190);
  assert.equal(parseTransferAmount("2147483647"), 2147483647);
});

test("doação identifica por resposta ou username validado e esconde saldos no grupo", async () => {
  const donor = { id: 1, telegramId: "100", name: "Doador" };
  const recipient = { id: 2, telegramId: "200", name: "Destinatário" };
  const chat = { id: -10, type: "supergroup" };
  const reply = { from: { id: 200, username: "Pessoa", is_bot: false } };
  const calls = [];
  const proposals = [];
  let matches = [recipient];
  let liveUsername = "PESSOA";
  const handlers = createDartTransferHandlers({
    findByTelegramId: async (id) => [donor, recipient].find((user) => user.telegramId === String(id)),
    findByUsername: async (username) => { assert.equal(username, "pessoa"); return matches; },
    getDartPlayer: async () => ({ dartsAvailable: 200 }),
    proposeTransfer: async (data) => {
      proposals.push(data);
      return { ...data, id: randomUUID(), expiresAt: new Date(Date.now() + 10000), status: "pending" };
    },
    request: async (method, body) => {
      calls.push({ method, body });
      if (method === "getChatMember") return { user: { id: 200, username: liveUsername, is_bot: false } };
    },
  });
  const command = (text, reply_to_message) => handlers.dartTransferCommand({
    chat, message_id: 2, text, reply_to_message,
  }, donor);
  await command("/doaracervo 190", reply);
  await command("/doaracervo 190 @PeSsOa");
  assert.equal(proposals.length, 2);
  assert.ok(proposals.every(({ amount, recipientId }) => amount === 190 && recipientId === 2));
  assert.ok(calls.filter(({ body }) => body.chat_id === -10).every(({ body }) => !body.text?.includes("Seu saldo")));
  assert.ok(calls.some(({ body }) => body.chat_id === "100" && body.text.includes("Seu saldo após a doação: 10")));

  liveUsername = "outro";
  await command("/doaracervo 190 @pessoa");
  matches = [recipient, donor];
  await command("/doaracervo 190 @pessoa");
  matches = [recipient];
  await command("/doaracervo 190 @pessoa", { from: { id: 100 } });
  await command("/doaracervo 190", { from: { id: 999 } });
  await command("/doaracervo 190", { from: { id: 100 } });
  await command("/doaracervo 190", { from: { id: 200, is_bot: true } });
  await command("/doaracervo 201", reply);
  assert.equal(proposals.length, 2);
});
