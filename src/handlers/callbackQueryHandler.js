const { telegramRequest } = require("../telegram");

const { handleDartCatalogCallback } = require("./dartCatalogCallbackHandler");

const { handleDartGameCallback } = require("./dartGameCallbackHandler");
const { handleDartCollectionCallback } = require("./dartCollectionCallbackHandler");
const { handleDartTransferCallback } = require("../commands/dartTransferCommand");

async function handleCallbackQuery(callbackQuery, context = {}) {
  if (await handleDartTransferCallback(callbackQuery)) return;
  const collectionCallbackHandled = await handleDartCollectionCallback(callbackQuery);
  if (collectionCallbackHandled) return;

  const catalogCallbackHandled = await handleDartCatalogCallback(callbackQuery);

  if (catalogCallbackHandled) {
    return;
  }

  const dartGameCallbackHandled = await handleDartGameCallback(callbackQuery, context);

  if (dartGameCallbackHandled) {
    return;
  }

  await telegramRequest("answerCallbackQuery", {
    callback_query_id: callbackQuery.id,

    text: "Essa ação não está mais disponível.",
  });
}

module.exports = {
  handleCallbackQuery,
};
