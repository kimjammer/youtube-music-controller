import { Jimp } from "./jimp";

export interface ArtworkImage {
	readonly width: number;
	readonly height: number;
	clone(): ArtworkImage;
	scaleToFit(options: { w: number; h: number }): ArtworkImage;
	crop(options: { x: number; y: number; w: number; h: number }): ArtworkImage;
	getBase64(mime: "image/png"): Promise<string>;
}

export type ArtworkReader = (url: string) => Promise<ArtworkImage>;
export type SongInfoQuadrant = "tl" | "tr" | "bl" | "br" | "full";

export interface ArtworkCacheOptions {
	maxEntries?: number;
	readImage?: ArtworkReader;
}

interface CachedArtworkEntry {
	source: ArtworkImage;
	scaled: Map<number, ArtworkImage>;
	variants: Map<string, string>;
}

const DEFAULT_MAX_ENTRIES = 16;
const NEO_VARIANT_KEY = "neo:50x50";

function normalizeQuadrant(quadrant: string | undefined): SongInfoQuadrant {
	if (quadrant === "tl" || quadrant === "tr" || quadrant === "bl" || quadrant === "br") {
		return quadrant;
	}
	return "full";
}

/**
 * Shared bounded LRU artwork cache with in-flight deduplication for source downloads
 * and rendered PNG variants across SongInfo, NeoSongInfo, and NeoSongTime.
 */
export class ArtworkCache {
	private readonly maxEntries: number;
	private readonly readImage: ArtworkReader;
	private readonly entries = new Map<string, CachedArtworkEntry>();
	private readonly inFlightSources = new Map<string, Promise<CachedArtworkEntry>>();
	private readonly inFlightVariants = new Map<string, Promise<string>>();

	constructor(options: ArtworkCacheOptions = {}) {
		this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
		this.readImage = options.readImage ?? (async (url: string) => (await Jimp.read(url)) as unknown as ArtworkImage);
	}

	public get size(): number {
		return this.entries.size;
	}

	public has(url: string): boolean {
		return this.entries.has(url);
	}

	public clear(): void {
		this.entries.clear();
		this.inFlightSources.clear();
		this.inFlightVariants.clear();
	}

	public getNeoThumbnail(url: string): Promise<string> {
		return this.getOrRenderVariant(url, NEO_VARIANT_KEY, (entry) => {
			const processed = entry.source.clone().scaleToFit({ w: 50, h: 50 });
			return processed.getBase64("image/png");
		});
	}

	public getSongInfoImage(url: string, quadrant?: string, gapComp?: boolean): Promise<string> {
		const normalizedQuadrant = normalizeQuadrant(quadrant);
		const gap = gapComp ? 32 : 0;
		const variantKey = `song-info:${normalizedQuadrant}:${gap}`;

		return this.getOrRenderVariant(url, variantKey, (entry) => {
			let scaled = entry.scaled.get(gap);
			if (!scaled) {
				scaled = entry.source.clone().scaleToFit({ w: 288 + gap, h: 288 + gap });
				entry.scaled.set(gap, scaled);
			}
			const cropped = this.cropQuadrant(scaled.clone(), normalizedQuadrant, gap);
			return cropped.getBase64("image/png");
		});
	}

	private getOrLoadEntry(url: string): Promise<CachedArtworkEntry> {
		const existing = this.entries.get(url);
		if (existing) {
			this.touch(url, existing);
			return Promise.resolve(existing);
		}

		const inFlight = this.inFlightSources.get(url);
		if (inFlight) {
			return inFlight;
		}

		const loadPromise = this.readImage(url)
			.then((source) => {
				const entry: CachedArtworkEntry = {
					source,
					scaled: new Map(),
					variants: new Map(),
				};
				this.setEntry(url, entry);
				return entry;
			})
			.finally(() => {
				this.inFlightSources.delete(url);
			});

		this.inFlightSources.set(url, loadPromise);
		return loadPromise;
	}

	private getOrRenderVariant(
		url: string,
		variantKey: string,
		render: (entry: CachedArtworkEntry) => Promise<string>
	): Promise<string> {
		const existing = this.entries.get(url);
		if (existing) {
			this.touch(url, existing);
			const cachedVariant = existing.variants.get(variantKey);
			if (cachedVariant !== undefined) {
				return Promise.resolve(cachedVariant);
			}
		}

		const inflightKey = `${url}\0${variantKey}`;
		const inFlight = this.inFlightVariants.get(inflightKey);
		if (inFlight) {
			return inFlight;
		}

		const renderPromise = this.getOrLoadEntry(url)
			.then(async (entry) => {
				const cachedVariant = entry.variants.get(variantKey);
				if (cachedVariant !== undefined) {
					return cachedVariant;
				}
				const rendered = await render(entry);
				entry.variants.set(variantKey, rendered);
				return rendered;
			})
			.finally(() => {
				this.inFlightVariants.delete(inflightKey);
			});

		this.inFlightVariants.set(inflightKey, renderPromise);
		return renderPromise;
	}

	private touch(url: string, entry: CachedArtworkEntry): void {
		this.entries.delete(url);
		this.entries.set(url, entry);
	}

	private setEntry(url: string, entry: CachedArtworkEntry): void {
		if (this.entries.has(url)) {
			this.entries.delete(url);
		}
		while (this.entries.size >= this.maxEntries) {
			const oldestKey = this.entries.keys().next().value;
			if (oldestKey === undefined) break;
			this.entries.delete(oldestKey);
		}
		this.entries.set(url, entry);
	}

	private cropQuadrant(image: ArtworkImage, quadrant: SongInfoQuadrant, gap: number): ArtworkImage {
		const halfW = Math.floor(image.width / 2);
		const halfH = Math.floor(image.height / 2);
		const halfGap = gap / 2;
		const cropW = halfW - halfGap;
		const cropH = halfH - halfGap;

		if (quadrant === "tl") {
			return image.crop({ x: 0, y: 0, w: cropW, h: cropH });
		}
		if (quadrant === "tr") {
			return image.crop({ x: halfW + halfGap, y: 0, w: cropW, h: cropH });
		}
		if (quadrant === "bl") {
			return image.crop({ x: 0, y: halfH + halfGap, w: cropW, h: cropH });
		}
		if (quadrant === "br") {
			return image.crop({ x: halfW + halfGap, y: halfH + halfGap, w: cropW, h: cropH });
		}
		return image.crop({ x: 0, y: 0, w: image.width, h: image.height });
	}
}

export const artworkCache = new ArtworkCache();
