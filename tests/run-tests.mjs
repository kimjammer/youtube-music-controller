import { rollup } from "rollup";
import typescript from "@rollup/plugin-typescript";
import nodeResolve from "@rollup/plugin-node-resolve";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const cacheRoot = path.resolve("node_modules/.cache");
fs.mkdirSync(cacheRoot, { recursive: true });
const tempDir = fs.mkdtempSync(path.join(cacheRoot, "ytmc-tests-"));
const outFile = path.join(tempDir, "lifecycle.test.mjs");

try {
	const bundle = await rollup({
		input: "tests/lifecycle.test.ts",
		external: ["@elgato/streamdeck", "ws", "jimp", /^node:/],
		plugins: [
			typescript({
				tsconfig: false,
				target: "ES2022",
				module: "ES2022",
				moduleResolution: "Bundler",
				customConditions: ["node"],
				esModuleInterop: true,
				strict: true,
				skipLibCheck: true,
				noImplicitOverride: true,
				sourceMap: false,
			}),
			nodeResolve({
				browser: false,
				exportConditions: ["node"],
				preferBuiltins: true,
			}),
		],
	});

	await bundle.write({
		file: outFile,
		format: "esm",
		inlineDynamicImports: true,
	});
	await bundle.close();

	const result = spawnSync(process.execPath, ["--test", outFile], {
		stdio: "inherit",
	});

	process.exitCode = result.status ?? 1;
} finally {
	fs.rmSync(tempDir, { recursive: true, force: true });
}
