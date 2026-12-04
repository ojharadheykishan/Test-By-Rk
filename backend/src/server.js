const { readEnvironment } = require("./config/env");
const prisma = require("./config/prisma");
const { createApp } = require("./app");

const env = readEnvironment();
const server = createApp({ db: prisma, env }).listen(env.PORT, () => {
  console.log(`TestBook Pro API listening on port ${env.PORT}`);
});

async function shutdown(signal) {
  console.log(`${signal} received; closing API server.`);
  server.close(async error => {
    if (error) {
      console.error("HTTP server shutdown failed", error);
      process.exitCode = 1;
    }
    await prisma.$disconnect();
    process.exit();
  });
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
