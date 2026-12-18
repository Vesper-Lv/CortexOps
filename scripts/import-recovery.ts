import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { importRecoveryDate } from "@/server/importers/managedRecoveryImport";

async function main() {
  const args = process.argv.slice(2);
  const options: Record<string, string> = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!["--data-root", "--date", "--database"].includes(args[i]) || !args[i + 1] || options[args[i]]) throw new Error("Expected --data-root, --date and --database");
    options[args[i]] = args[i + 1];
  }
  if (!options["--date"] || !path.isAbsolute(options["--data-root"] ?? "") || !path.isAbsolute(options["--database"] ?? "")) throw new Error("Explicit absolute data root and database are required");
  const client = new PrismaClient({ datasources: { db: { url: `file:${options["--database"]}` } } });
  try {
    process.stdout.write(JSON.stringify(await importRecoveryDate(options["--data-root"], options["--date"], client)) + "\n");
  } finally { await client.$disconnect(); }
}
main().catch((e: unknown) => { process.stderr.write((e instanceof Error ? e.message : "import failed") + "\n"); process.exitCode = 1; });
