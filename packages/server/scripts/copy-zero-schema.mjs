import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

const source = resolve(process.cwd(), "src/zero/schema.ts");
const target = resolve(process.cwd(), "../client/src/zero/schema.ts");
mkdirSync(dirname(target), { recursive: true });
copyFileSync(source, target);
console.log(`Copied generated schema to ${target}`);
