const http = require("node:http");

const healthBody = JSON.stringify({ status: "ok", service: "telegram-bot" });

function resolvePort(port) {
  const parsedPort = Number(port ?? process.env.PORT ?? 3000);

  if (!Number.isInteger(parsedPort) || parsedPort < 0 || parsedPort > 65535) {
    throw new RangeError("PORT deve ser um número inteiro entre 0 e 65535.");
  }

  return parsedPort;
}

function startHealthServer({ port } = {}) {
  const server = http.createServer((request, response) => {
    if (request.url === "/health" && ["GET", "HEAD"].includes(request.method)) {
      response.writeHead(200, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "Content-Length": Buffer.byteLength(healthBody),
      });
      response.end(request.method === "HEAD" ? undefined : healthBody);
      return;
    }

    response.writeHead(404, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ status: "not_found" }));
  });

  return new Promise((resolve, reject) => {
    const handleError = (error) => reject(error);
    server.once("error", handleError);
    server.listen(resolvePort(port), "0.0.0.0", () => {
      server.off("error", handleError);
      resolve(server);
    });
  });
}

function closeHealthServer(server) {
  if (!server?.listening) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

module.exports = { startHealthServer, closeHealthServer };
