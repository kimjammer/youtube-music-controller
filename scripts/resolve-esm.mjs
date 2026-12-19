import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

registerHooks({
	resolve(specifier, context, nextResolve) {
		try {
			return nextResolve(specifier, context);
		} catch (error) {
			if ((specifier.startsWith("./") || specifier.startsWith("../")) && !specifier.endsWith(".js") && context.parentURL) {
				const candidate = new URL(`${specifier}.js`, context.parentURL);
				if (existsSync(fileURLToPath(candidate))) {
					return nextResolve(`${specifier}.js`, context);
				}
			}
			throw error;
		}
	}
});
