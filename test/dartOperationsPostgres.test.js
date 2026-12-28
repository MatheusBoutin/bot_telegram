const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");

// Run against a disposable, already migrated PostgreSQL database on loopback.
if (process.env.LITERARY_TEST_POSTGRES !== "1") {
  test("operações do acervo no PostgreSQL local", { skip: "LITERARY_TEST_POSTGRES=1 habilita esta suíte" }, () => {});
} else {
  assert.equal(process.env.NODE_ENV, "test");
  assert.equal(process.env.DB_HOST, "127.0.0.1");
  const { sequelize, User, DartCharacter, DartPlayer, Franchise, DartCollectionEntry } = require("../src/database/models");
  const { DartTransfer, DartDrawBatch } = require("../src/database/models/DartOperations");
  const game = require("../src/services/dartGameService");
  const batch = require("../src/services/dartDrawBatchService");
  const { proposeTransfer, resolveTransfer } = require("../src/services/dartTransferService");
  const { createDartTransferHandlers } = require("../src/commands/dartTransferCommand");
  const { MAX_DART_BALANCE } = require("../src/config/dartGameConfig");

  after(() => sequelize.close());
  let telegramId = Date.now();
  let messageId = 0;
  const yesterday = game.getDartDay(new Date(Date.now() - 86_400_000));

  async function user(balance, day = game.getDartDay()) {
    const record = await User.create({ telegramId: String(++telegramId), name: `Usuário ${telegramId}` });
    if (balance !== undefined) await DartPlayer.create({ userId: record.id, dartsAvailable: balance, dartsRefreshedOn: day });
    return record;
  }

  async function cards() {
    const franchise = await Franchise.create({ name: "Estante", normalizedName: randomUUID() });
    const characters = [];
    for (const rarity of ["common", "uncommon", "rare", "epic", "legendary"]) {
      characters.push(await DartCharacter.create({
        franchiseId: franchise.id, name: rarity, normalizedName: rarity, description: rarity, rarity, imageFileId: rarity,
      }));
    }
    return { franchise, characters };
  }

  function balances(...users) {
    return Promise.all(users.map(async ({ id }) => (await DartPlayer.findOne({ where: { userId: id } }))?.dartsAvailable));
  }

  const proposalData = (donor, recipient, amount) => ({
    chatId: -Number(donor.telegramId), messageId: ++messageId, donorId: donor.id, recipientId: recipient.id, amount,
  });
  const proposal = (donor, recipient, amount) => proposeTransfer(proposalData(donor, recipient, amount));
  const confirm = (transfer, user, cancel = false) =>
    resolveTransfer({ id: transfer.id, chatId: transfer.chatId, actorTelegramId: user.telegramId, cancel });

  test("dez sorteios independentes usam cada faixa original de raridade", async () => {
    const { franchise } = await cards();
    const values = [0, .599, .60, .849, .85, .949, .95, .989, .99, .999];
    let calls = 0;
    const result = await game.drawCharacters(franchise, 10, undefined, () => values[calls++]);
    assert.equal(calls, 10);
    assert.deepEqual(result.map(({ rarity }) => rarity), [
      "common", "common", "uncommon", "uncommon", "rare", "rare", "epic", "epic", "legendary", "legendary",
    ]);
  });

  test("lote aleatório inclui estantes recém-cadastradas e exclui as arquivadas ou sem cartas ativas", async () => {
    const first = await cards();
    const archived = await cards();
    await archived.franchise.update({ active: false });
    const inactive = await cards();
    await DartCharacter.update({ active: false }, { where: { franchiseId: inactive.franchise.id } });
    const empty = await Franchise.create({ name: "Vazia", normalizedName: randomUUID() });
    const newest = await cards();
    const reader = await user(20);
    const eligible = (await game.getPlayableFranchises())
      .map(({ franchise }) => franchise.id).sort((a, b) => a - b);
    for (const shelf of [archived.franchise, inactive.franchise, empty]) {
      assert.ok(!eligible.includes(shelf.id));
      assert.deepEqual(await batch.prepareBatch(randomUUID(), reader.id, shelf.id), { status: "empty" });
    }
    const targetIds = [
      newest.franchise.id, newest.franchise.id, first.franchise.id, newest.franchise.id, first.franchise.id,
      first.franchise.id, newest.franchise.id, newest.franchise.id, newest.franchise.id, first.franchise.id,
    ];
    const rolls = targetIds.flatMap((id) => [(eligible.indexOf(id) + 0.5) / eligible.length, 0]);
    let calls = 0;
    const id = randomUUID();
    const result = await batch.prepareBatch(id, reader.id, null, () => rolls[calls++]);
    assert.equal(calls, 20);
    assert.equal(result.status, "prepared");
    assert.deepEqual(result.draws.map(({ shelf }) => shelf.id), targetIds);
    assert.deepEqual(result.draws.map(({ card }) => card.rarity), Array(10).fill("common"));
    assert.deepEqual(await balances(reader), [10]);
    assert.equal(await batch.startBatchDelivery(id), true);
    await batch.recordBatchDelivery(id, targetIds.map((_, index) => ({ index, messageId: index + 1 })));
    assert.deepEqual(await batch.settleBatch(id), { delivered: 10, refunded: 0, newCards: 2, balance: 10 });
    const entries = await DartCollectionEntry.findAll({ where: { userId: reader.id }, order: [["quantity", "ASC"]] });
    assert.deepEqual(entries.map(({ quantity }) => quantity), [4, 6]);
  });

  test("lote debita dez uma única vez e contabiliza todas as cópias inéditas e repetidas", async () => {
    const { franchise, characters } = await cards();
    await DartCharacter.update({ active: false }, { where: { id: characters.slice(1).map(({ id }) => id) } });
    const reader = await user(200);
    const id = randomUUID();
    const preparations = await Promise.all([batch.prepareBatch(id, reader.id, franchise.id), batch.prepareBatch(id, reader.id, franchise.id)]);
    assert.deepEqual(preparations.map(({ status }) => status).sort(), ["duplicate", "prepared"]);
    assert.deepEqual(preparations.find(({ draws }) => draws).draws.map(({ shelf }) => shelf.id), Array(10).fill(franchise.id));
    assert.deepEqual(await balances(reader), [190]);
    assert.equal(await batch.startBatchDelivery(id), true);
    assert.equal(await batch.startBatchDelivery(id), false);
    await batch.recordBatchDelivery(id, Array.from({ length: 10 }, (_, index) => ({ index, messageId: 100 + index })));
    const settled = await Promise.all([batch.settleBatch(id), batch.settleBatch(id)]);
    assert.deepEqual(settled.filter(Boolean), [{ delivered: 10, refunded: 0, newCards: 1, balance: 190 }]);
    assert.equal((await DartCollectionEntry.findOne({ where: { userId: reader.id, characterId: characters[0].id } })).quantity, 10);
    assert.deepEqual(await batch.prepareBatch(randomUUID(), (await user(7)).id, franchise.id), { status: "insufficient", balance: 7 });
  });

  test("recuperação devolve o não enviado, liquida entregas observadas e preserva o incerto", async () => {
    const { franchise } = await cards();
    const [unsent, partial, uncertain, rejected] = await Promise.all(Array.from({ length: 4 }, () => user(10)));
    const ids = await Promise.all([unsent, partial, uncertain, rejected].map(async (reader) => {
      const id = randomUUID();
      assert.equal((await batch.prepareBatch(id, reader.id, franchise.id)).status, "prepared");
      return id;
    }));
    for (const id of ids.slice(1)) assert.equal(await batch.startBatchDelivery(id), true);
    await batch.recordBatchDelivery(ids[1], [{ index: 4, messageId: 100 }]);
    await batch.recordBatchDelivery(ids[3], []);
    await batch.recoverBatches((_id, error) => { throw error; });
    assert.deepEqual(await balances(unsent, partial, uncertain, rejected), [10, 9, 0, 10]);
    assert.equal((await DartDrawBatch.findByPk(ids[2])).status, "sending");
    assert.equal(await DartCollectionEntry.count({ where: { userId: partial.id } }), 1);
    assert.equal(await DartCollectionEntry.count({ where: { userId: rejected.id } }), 0);
  });

  test("transfere 190 de 200, guarda histórico e impede reinício, terceiros e confirmação duplicada", async () => {
    const donor = await user(200);
    const recipient = await user(30);
    const data = proposalData(donor, recipient, 190);
    const transfer = await proposeTransfer(data);
    assert.equal((await proposeTransfer(data)).id, transfer.id);
    assert.equal((await confirm(transfer, recipient)).status, "forbidden");
    assert.equal((await confirm(transfer, recipient, true)).status, "forbidden");
    const results = await Promise.all([confirm(transfer, donor), confirm(transfer, donor)]);
    assert.deepEqual(results.map(({ status }) => status).sort(), ["completed", "unavailable"]);
    assert.deepEqual(await balances(donor, recipient), [10, 220]);
    const history = await DartTransfer.findByPk(transfer.id);
    assert.equal(history.idempotencyKey, `${data.chatId}:${data.messageId}`);
    assert.deepEqual([history.donorId, history.recipientId, history.amount], [donor.id, recipient.id, 190]);
    assert.ok(history.transferredAt instanceof Date);
    assert.equal((await proposeTransfer(data)).status, "completed");
  });

  test("doação de saldo inteiro inicializa destinatário uma vez e revalida saldo; cancelada e expirada não movem crédito", async () => {
    const donor = await user(15);
    const recipient = await user();
    const cancelled = await proposal(donor, recipient, 10);
    assert.equal((await confirm(cancelled, donor, true)).status, "cancelled");
    assert.equal((await confirm(cancelled, donor)).status, "unavailable");
    const expired = await proposal(donor, recipient, 10);
    await expired.update({ expiresAt: new Date(0) });
    assert.equal((await confirm(expired, donor)).status, "unavailable");
    const insufficient = await proposal(donor, recipient, 16);
    assert.equal((await confirm(insufficient, donor)).status, "insufficient");
    assert.deepEqual(await balances(donor, recipient), [15, undefined]);
    assert.equal((await confirm(await proposal(donor, recipient, 15), donor)).status, "completed");
    assert.deepEqual(await balances(donor, recipient), [0, 25]);
    assert.equal((await game.getDartPlayer(recipient)).dartsAvailable, 25);
  });

  test("transferências inversas e renovação concorrente mantêm o total sem deadlock", async () => {
    const donor = await user(200, yesterday);
    const recipient = await user(30, yesterday);
    const first = await proposal(donor, recipient, 20);
    const second = await proposal(recipient, donor, 15);
    const outcomes = await Promise.all([confirm(first, donor), confirm(second, recipient), game.getDartPlayer(donor)]);
    assert.deepEqual(outcomes.slice(0, 2).map(({ status }) => status), ["completed", "completed"]);
    assert.deepEqual(await balances(donor, recipient), [205, 45]);
  });

  test("lote, consumo individual e transferência concorrentes compartilham o mesmo saldo", async () => {
    const { franchise } = await cards();
    const donor = await user(30);
    const recipient = await user(0);
    const transfer = await proposal(donor, recipient, 19);
    const batchId = randomUUID();
    const results = await Promise.all([
      batch.prepareBatch(batchId, donor.id, franchise.id), game.consumeDart(donor), confirm(transfer, donor),
    ]);
    assert.equal(results[0].status, "prepared");
    assert.equal(results[1].consumed, true);
    assert.equal(results[2].status, "completed");
    assert.deepEqual(await balances(donor, recipient), [0, 19]);
    assert.equal((await batch.settleBatch(batchId)).refunded, 10);
    assert.deepEqual(await balances(donor, recipient), [10, 19]);
  });

  test("rollback desfaz ambos os saldos quando gravar histórico falha depois dos débitos", async () => {
    const donor = await user(200);
    const recipient = await user(30);
    const transfer = await proposal(donor, recipient, 190);
    DartTransfer.addHook("beforeUpdate", "simulateHistoryFailure", () => { throw new Error("falha no histórico"); });
    try {
      await assert.rejects(confirm(transfer, donor), /falha no histórico/);
    } finally {
      DartTransfer.removeHook("beforeUpdate", "simulateHistoryFailure");
    }
    assert.deepEqual(await balances(donor, recipient), [200, 30]);
    assert.equal((await transfer.reload()).status, "pending");
    assert.equal((await confirm(transfer, donor)).status, "completed");
  });

  test("crédito simultâneo respeita o limite numérico e reserva espaço para estorno do álbum", async () => {
    const { franchise } = await cards();
    const reader = await user(MAX_DART_BALANCE);
    const donor = await user(20);
    const id = randomUUID();
    assert.equal((await batch.prepareBatch(id, reader.id, franchise.id)).status, "prepared");
    assert.equal((await confirm(await proposal(donor, reader, 1), donor)).status, "overflow");
    assert.equal((await batch.settleBatch(id)).balance, MAX_DART_BALANCE);
    assert.deepEqual(await balances(donor, reader), [20, MAX_DART_BALANCE]);
  });

  test("falha na notificação privada não reverte ou duplica o crédito", async (t) => {
    t.mock.method(console, "warn", () => {});
    const donor = await user(200);
    const recipient = await user(30);
    const transfer = await proposal(donor, recipient, 190);
    const calls = [];
    const { handleDartTransferCallback } = createDartTransferHandlers({
      request: async (method, body) => {
        calls.push({ method, body });
        if (body.chat_id === recipient.telegramId) throw new Error("chat not found");
      },
    });
    const query = {
      id: "gift", from: { id: Number(donor.telegramId) }, data: `donate:yes:${transfer.id}`,
      message: { message_id: 3, chat: { id: Number(transfer.chatId), type: "group" } },
    };
    await handleDartTransferCallback(query);
    await handleDartTransferCallback(query);
    assert.deepEqual(await balances(donor, recipient), [10, 220]);
    assert.equal(calls.filter(({ body }) => body.chat_id === recipient.telegramId).length, 1);
    const publicText = calls.find(({ method, body }) => method === "sendMessage" && body.chat_id === query.message.chat.id).body.text;
    assert.equal(publicText, "✅ Doação realizada com sucesso!");
  });
}
