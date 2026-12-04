require("dotenv").config({ path: require("node:path").resolve(__dirname, "../../.env") });
const prisma = require("../src/config/prisma");

async function main() {
  await Promise.all([
    prisma.role.upsert({ where: { name: "STUDENT" }, update: {}, create: { name: "STUDENT" } }),
    prisma.role.upsert({ where: { name: "ADMIN" }, update: {}, create: { name: "ADMIN" } })
  ]);
  console.log("Provisioned STUDENT and ADMIN roles. No default admin account was created.");
}

main().catch(error => {
  console.error("Database seed failed", error);
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
