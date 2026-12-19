import { createJimp } from "@jimp/core";
import jpeg from "@jimp/js-jpeg";
import png from "@jimp/js-png";
import * as crop from "@jimp/plugin-crop";
import * as resize from "@jimp/plugin-resize";

export const Jimp = createJimp({
	formats: [jpeg, png],
	plugins: [crop.methods, resize.methods],
});
