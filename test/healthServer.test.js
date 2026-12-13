const assert = require("node:assert/strict");
const http = require("node:http");
const { after, before, test } = require("node:test");

const {
  startHealthServer,
  closeHealthServer,
} = require("../src/http/healthServer");

let server;
let baseUrl;

function request(path, method = "GET") {
  return new Promise((resolve, reject) => {
    http
      .get(`${baseUrl}${path}`, { method }, (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          body += chunk;
        });
        response.on("end", () => resolve({ response, body }));
      })
      .on("error", reject);
  });
}

before(async () => {
  const previousPort = process.env.PORT;
  process.env.PORT = "0";
  try {
    server = await startHealthServer();
  } finally {
    if (previousPort === undefined) {
      delete process.env.PORT;
    } else {
      process.env.PORT = previousPort;
    }
  }
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await closeHealthServer(server);
  assert.equal(server.listening, false);
});

test("GET /health retorna status e JSON de saúde", async () => {
  const { response, body } = await request("/health");
  const data = JSON.parse(body);

  assert.equal(response.statusCode, 200);
  assert.equal(response.headers["content-type"], "application/json");
  assert.equal(response.headers["cache-control"], "no-store");
  assert.deepEqual(data, { status: "ok", service: "telegram-bot" });
});

test("HEAD /health retorna 200 sem corpo", async () => {
  const { response, body } = await request("/health", "HEAD");
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers["content-type"], "application/json");
  assert.equal(response.headers["cache-control"], "no-store");
  assert.equal(body, "");
});

test("chamadas consecutivas funcionam sem carregar o banco, Telegram ou polling", async () => {
  for (let attempt = 0; attempt < 5; attempt++) {
    const { response } = await request("/health");
    assert.equal(response.statusCode, 200);
  }

  for (const dependency of [
    "../src/database/models",
    "../src/telegram",
    "../src/services/pollingService",
    "../src/index",
  ]) {
    assert.equal(require.cache[require.resolve(dependency)], undefined);
  }
});

test("servidor respeita PORT e escuta em todas as interfaces IPv4", async (t) => {
  const previousPort = process.env.PORT;
  process.env.PORT = String(server.address().port);
  try {
    await assert.rejects(async () => {
      const unexpectedServer = await startHealthServer();
      t.after(() => closeHealthServer(unexpectedServer));
    }, { code: "EADDRINUSE" });
  } finally {
    if (previousPort === undefined) {
      delete process.env.PORT;
    } else {
      process.env.PORT = previousPort;
    }
  }
  assert.equal(server.address().address, "0.0.0.0");
});

test("rota desconhecida retorna 404", async () => {
  const { response, body } = await request("/desconhecida");
  assert.equal(response.statusCode, 404);
  assert.deepEqual(JSON.parse(body), { status: "not_found" });
});

test("servidor pode ser encerrado de forma controlada", async () => {
  const temporaryServer = await startHealthServer({ port: 0 });
  await closeHealthServer(temporaryServer);
  assert.equal(temporaryServer.listening, false);
});
