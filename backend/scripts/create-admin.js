require("dotenv").config({ path: require("node:path").resolve(__dirname, "../../.env") });
const bcrypt = require("bcryptjs");
const prisma = require("../src/config/prisma");

async function main() {
  const { ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_NAME } = process.env;
  if (!ADMIN_EMAIL || !ADMIN_PASSWORD || !ADMIN_NAME) throw new Error("Set ADMIN_EMAIL, ADMIN_PASSWORD and ADMIN_NAME in the environment.");
  if (ADMIN_PASSWORD.length < 12) throw new Error("ADMIN_PASSWORD must contain at least 12 characters.");
  const role = await prisma.role.findUnique({ where: { name: "ADMIN" } });
  if (!role) throw new Error("Admin role is not provisioned. Run `npm run db:seed` first.");
  const passwordHash = await bcrypt.hash(ADMIN_PASSWORD, 12);
  await prisma.user.upsert({
    where: { email: ADMIN_EMAIL.toLowerCase() },
    update: { name: ADMIN_NAME, passwordHash, roleId: role.id, status: "ACTIVE" },
    create: { name: ADMIN_NAME, email: ADMIN_EMAIL.toLowerCase(), passwordHash, roleId: role.id }
  });
  console.log(`Admin account provisioned for ${ADMIN_EMAIL.toLowerCase()}.`);
}

main().catch(error => {
  console.error("Admin provisioning failed", error);
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
