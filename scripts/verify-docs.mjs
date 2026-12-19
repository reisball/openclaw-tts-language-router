import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyDocumentation } from "./lib/docs-verification.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const result = verifyDocumentation({ root });
if (result.errors.length) {
  console.error(result.errors.join("\n"));
  process.exitCode = 1;
} else {
  console.log(`Documentation verified offline: ${result.files} files, ${result.links} links, ${result.jsonExamples} JSON examples (${result.configurations} plugin configurations).`);
}
