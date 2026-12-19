import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const ROOT_DIR = process.cwd();
const TEST_DIST_DIR = path.join(ROOT_DIR, ".test-dist");
const TSC_BIN = path.join(ROOT_DIR, "node_modules", "typescript", "bin", "tsc");

function collectTestFiles(dir, suffix) {
	if (!fs.existsSync(dir)) {
		return [];
	}

	const entries = fs.readdirSync(dir, { withFileTypes: true });
	const files = [];

	for (const entry of entries) {
		const fullPath = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			files.push(...collectTestFiles(fullPath, suffix));
		} else if (entry.isFile() && entry.name.endsWith(suffix)) {
			files.push(fullPath);
		}
	}

	return files;
}

// Start from a clean build output so removed tests cannot linger
fs.rmSync(TEST_DIST_DIR, { recursive: true, force: true });

const compileResult = spawnSync(process.execPath, [TSC_BIN, "-p", "tsconfig.test.json"], {
	cwd: ROOT_DIR,
	stdio: "inherit",
});

if (compileResult.status !== 0) {
	process.exit(compileResult.status ?? 1);
}

const testFiles = [
	...collectTestFiles(path.join(TEST_DIST_DIR, "tests"), ".test.js"),
	...collectTestFiles(path.join(TEST_DIST_DIR, "test"), ".test.js"),
	...collectTestFiles(path.join(ROOT_DIR, "tests"), ".test.mjs"),
	...collectTestFiles(path.join(ROOT_DIR, "test"), ".test.mjs"),
].sort();

if (testFiles.length === 0) {
	console.error("No test files found.");
	process.exit(1);
}

const testResult = spawnSync(
	process.execPath,
	["--import", "./scripts/resolve-esm.mjs", "--test", ...testFiles],
	{
		cwd: ROOT_DIR,
		stdio: "inherit",
	}
);

process.exit(testResult.status ?? 1);
