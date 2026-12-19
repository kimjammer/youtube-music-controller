import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Jimp } from "../src/common/jimp.ts";

const PNG_DATA_URI_PREFIX = "data:image/png;base64,";

describe("minimal Jimp factory", () => {
	it("decodes a JPEG buffer, scales, crops, and encodes to PNG base64", async () => {
		const source = new Jimp({ width: 120, height: 80, color: 0xff3366ff });
		const jpegBuffer = await source.getBuffer("image/jpeg");

		const decoded = await Jimp.read(jpegBuffer);
		assert.equal(decoded.width, 120);
		assert.equal(decoded.height, 80);

		const scaled = decoded.scaleToFit({ w: 60, h: 60 });
		assert.equal(scaled.width, 60);
		assert.equal(scaled.height, 40);

		const cropped = scaled.crop({ x: 0, y: 0, w: 30, h: 20 });
		assert.equal(cropped.width, 30);
		assert.equal(cropped.height, 20);

		const dataUri = await cropped.getBase64("image/png");
		assert.ok(dataUri.startsWith(PNG_DATA_URI_PREFIX), "Expected PNG data URI prefix");

		const roundTripped = await Jimp.read(Buffer.from(dataUri.slice(PNG_DATA_URI_PREFIX.length), "base64"));
		assert.equal(roundTripped.width, 30);
		assert.equal(roundTripped.height, 20);
	});

	it("decodes a PNG buffer, scales, crops, and encodes to PNG base64", async () => {
		const source = new Jimp({ width: 200, height: 200, color: 0x1188eeff });
		const pngBuffer = await source.getBuffer("image/png");

		const decoded = await Jimp.read(pngBuffer);
		assert.equal(decoded.width, 200);
		assert.equal(decoded.height, 200);

		const scaled = decoded.scaleToFit({ w: 50, h: 50 });
		assert.equal(scaled.width, 50);
		assert.equal(scaled.height, 50);

		const cropped = scaled.crop({ x: 10, y: 10, w: 25, h: 25 });
		assert.equal(cropped.width, 25);
		assert.equal(cropped.height, 25);

		const dataUri = await cropped.getBase64("image/png");
		assert.ok(dataUri.startsWith(PNG_DATA_URI_PREFIX), "Expected PNG data URI prefix");

		const roundTripped = await Jimp.read(Buffer.from(dataUri.slice(PNG_DATA_URI_PREFIX.length), "base64"));
		assert.equal(roundTripped.width, 25);
		assert.equal(roundTripped.height, 25);
	});

	it("rejects unsupported image formats cleanly", async () => {
		// Minimal GIF89a 1x1 buffer
		const gifBuffer = Buffer.from(
			"47494638396101000100800000ffffff0000002c00000000010001000002024401003b",
			"hex"
		);
		await assert.rejects(() => Jimp.read(gifBuffer));
	});
});
