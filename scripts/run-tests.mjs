import { rollup } from "rollup";
import typescript from "@rollup/plugin-typescript";
import path from "node:path";
import fs from "node:fs";
import { spawnSync } from "node:child_process";

const outDir = path.resolve("node_modules/.cache/ytm-test");
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, "neo-actions.test.mjs");

const bundle = await rollup({
	input: "test/neo-actions.test.ts",
	external: (id) => id.startsWith("node:") || (!id.startsWith(".") && !path.isAbsolute(id)),
	plugins: [
		typescript({
			tsconfig: false,
			target: "ES2022",
			module: "ES2022",
			moduleResolution: "bundler",
			experimentalDecorators: false,
			include: ["test/**/*.ts", "src/actions/neo-song-*.ts", "src/common/*.ts"],
			exclude: ["src/common/utils.ts"]
		})
	]
});

await bundle.write({
	file: outFile,
	format: "esm",
	inlineDynamicImports: true
});
await bundle.close();

const result = spawnSync(process.execPath, ["--test", outFile], {
	stdio: "inherit"
});

process.exit(result.status ?? 1);
