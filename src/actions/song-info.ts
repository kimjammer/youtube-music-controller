import streamDeck, {
	action,
	DidReceiveSettingsEvent,
	KeyDownEvent,
	SingletonAction,
	WillAppearEvent,
	WillDisappearEvent,
} from "@elgato/streamdeck";
import {ApiClient} from "../common/api-client";
import {Endpoints} from "../common/endpoints";
import {Jimp} from "../common/jimp";
import {WsClient} from "../common/ws-client";
import {DataTypes, PlayerInfoData, VideoChangedData} from "../common/api-types";
import {findInstance, findInstanceIndex} from "../common/utils";

/**
 * Display info about current song
 */
@action({ UUID: "com.kimjammer.youtube-music-controller.song-info" })
export class SongInfo extends SingletonAction<SongInfoSettings> {
	private crrImageURL: string = "";
	private title: string = "";
	private artist: string = "";
	private album: string = "";

	private instances: Instance[] = [];

	constructor(wsClient: WsClient) {
		super();
		wsClient.subscribe(DataTypes.PlayerInfo, this.onPlayerInfo.bind(this));
		wsClient.subscribe(DataTypes.VideoChanged, this.onVideoChanged.bind(this));
	}

	override async onWillAppear(ev: WillAppearEvent<SongInfoSettings>): Promise<void> {
		const { settings, changed } = this.normalizeSettings(ev.payload.settings);
		ev.payload.settings = settings;

		//Add current instance to list before awaiting async IPC so onWillDisappear can clean it up
		let instance: Instance = {
			ev: ev,
			scrollingInterval: undefined,
			scrollIndices: [0, 0, 0],
			lastTitle: "",
			isUpdatingTitle: false,
			pendingTitleUpdate: false,
		};
		this.instances.push(instance);

		//Initialize missing or invalid settings to default values in a single IPC call
		if (changed) {
			await ev.action.setSettings(settings);
		}

		if (!this.instances.includes(instance)) {
			return;
		}

		await this.syncTitleAndScrolling(instance);
	}

	override onWillDisappear(ev: WillDisappearEvent<SongInfoSettings>): void {
		let instance = findInstance(this.instances, ev) as Instance;
		let instanceIndex = findInstanceIndex(this.instances, ev);

		if (!instance || instanceIndex == null) return;

		//Remove instance from list
		this.instances.splice(instanceIndex, 1);

		this.clearScrollingInterval(instance);
	}

	override async onKeyDown(ev: KeyDownEvent<SongInfoSettings>): Promise<void> {
		try {
			await ApiClient.post(Endpoints.TogglePlay);
		} catch (error) {
			await ev.action.showAlert();
		}
	}

	override async onDidReceiveSettings(ev: DidReceiveSettingsEvent<SongInfoSettings>): Promise<void> {
		//Find instance
		let instance = findInstance(this.instances, ev) as Instance;

		if (!instance) {
			return;
		}

		//Normalize and update settings
		const { settings } = this.normalizeSettings(ev.payload.settings);
		instance.ev.payload.settings = settings;

		await this.syncTitleAndScrolling(instance);
		if (this.crrImageURL !== "" && this.instances.includes(instance)) {
			await this.updateImage(instance.ev);
		}
	}

	private async onPlayerInfo(data: PlayerInfoData): Promise<void> {
		const prevTitle = this.title;
		const prevArtist = this.artist;
		const prevAlbum = this.album;

		if (data.song) {
			this.crrImageURL = data.song.imageSrc ?? "";
			this.title = data.song.title;
			this.artist = data.song.artist;
			this.album = data.song.album ?? "";
		} else {
			this.crrImageURL = "";
			this.title = "";
			this.artist = "";
			this.album = "";
		}

		const metadataChanged =
			prevTitle !== this.title || prevArtist !== this.artist || prevAlbum !== this.album;

		for (let instance of [...this.instances]) {
			if (!this.instances.includes(instance)) continue;
			if (!instance.ev.action.isKey()) continue;
			if (metadataChanged) {
				instance.scrollIndices = [0, 0, 0];
			}
			await this.syncTitleAndScrolling(instance);
			if (!this.instances.includes(instance)) continue;
			if (this.crrImageURL !== "") {
				await this.updateImage(instance.ev);
			} else {
				await instance.ev.action.setImage("imgs/plugin/category-icon");
			}
		}
	}

	private async onVideoChanged(data: VideoChangedData): Promise<void> {
		const prevTitle = this.title;
		const prevArtist = this.artist;
		const prevAlbum = this.album;

		this.crrImageURL = data.song.imageSrc ?? "";
		this.title = data.song.title;
		this.artist = data.song.artist;
		this.album = data.song.album ?? "";

		const metadataChanged =
			prevTitle !== this.title || prevArtist !== this.artist || prevAlbum !== this.album;

		for (let instance of [...this.instances]) {
			if (!this.instances.includes(instance)) continue;
			if (!instance.ev.action.isKey()) continue;
			if (metadataChanged) {
				instance.scrollIndices = [0, 0, 0];
			}
			await this.syncTitleAndScrolling(instance);
			if (!this.instances.includes(instance)) continue;
			if (this.crrImageURL !== "") {
				await this.updateImage(instance.ev);
			} else {
				await instance.ev.action.setImage("imgs/plugin/category-icon");
			}
		}
	}

	private normalizeScrollSpeed(value: unknown): number {
		if (value === undefined || value === null || value === "" || typeof value === "boolean") {
			return 5;
		}
		const parsed = Number(value);
		if (!Number.isFinite(parsed)) {
			return 5;
		}
		return Math.min(10, Math.max(1, parsed));
	}

	private normalizeSettings(rawSettings: Partial<SongInfoSettings> | undefined): {
		settings: SongInfoSettings;
		changed: boolean;
	} {
		const current = rawSettings ?? {};
		let changed = false;

		let shownText: string[];
		if (Array.isArray(current.shownText)) {
			shownText = current.shownText;
		} else {
			shownText = [];
			changed = true;
		}

		const scrollSpeed = this.normalizeScrollSpeed(current.scrollSpeed);
		if (current.scrollSpeed !== scrollSpeed) {
			changed = true;
		}

		let quadrant: string;
		if (typeof current.quadrant === "string" && current.quadrant.length > 0) {
			quadrant = current.quadrant;
		} else {
			quadrant = "full";
			changed = true;
		}

		let gapComp: boolean;
		if (current.gapComp === undefined) {
			gapComp = true;
			changed = true;
		} else {
			gapComp = Boolean(current.gapComp);
			if (current.gapComp !== gapComp) {
				changed = true;
			}
		}

		return {
			settings: {
				...current,
				shownText,
				scrollSpeed,
				quadrant,
				gapComp,
			},
			changed,
		};
	}

	private needsScrolling(settings: SongInfoSettings): boolean {
		const shownText = settings.shownText;
		if (!Array.isArray(shownText) || shownText.length === 0) {
			return false;
		}
		if (shownText.includes("title") && typeof this.title === "string" && this.title.length >= 6) {
			return true;
		}
		if (shownText.includes("artist") && typeof this.artist === "string" && this.artist.length >= 6) {
			return true;
		}
		if (shownText.includes("album") && typeof this.album === "string" && this.album.length >= 6) {
			return true;
		}
		return false;
	}

	private clearScrollingInterval(instance: Instance): void {
		if (instance.scrollingInterval !== undefined) {
			clearInterval(instance.scrollingInterval);
			instance.scrollingInterval = undefined;
		}
	}

	private updateScrollingInterval(instance: Instance): void {
		this.clearScrollingInterval(instance);

		if (!this.instances.includes(instance) || !instance.ev.action.isKey()) {
			return;
		}

		if (!this.needsScrolling(instance.ev.payload.settings)) {
			return;
		}

		const scrollSpeed = this.normalizeScrollSpeed(instance.ev.payload.settings.scrollSpeed);
		instance.scrollingInterval = setInterval(
			this.updateTitle.bind(this),
			1000 / scrollSpeed,
			instance.ev
		);
	}

	private async syncTitleAndScrolling(instance: Instance): Promise<void> {
		this.clearScrollingInterval(instance);
		await this.updateTitle(instance.ev, true);
		this.updateScrollingInterval(instance);
	}

	private async updateImage(ev: WillAppearEvent<SongInfoSettings> | DidReceiveSettingsEvent<SongInfoSettings>) {
		if (!ev.action.isKey()) return;
		if (!this.crrImageURL) {
			await ev.action.setImage("imgs/plugin/category-icon");
			return;
		}
		let gap = ev.payload.settings.gapComp ? 32: 0;
		let albumImage;
		try {
			albumImage = await Jimp.read(this.crrImageURL);
		} catch {
			await ev.action.setImage("imgs/plugin/category-icon");
			return;
		}
		let processed = albumImage.scaleToFit({w: 288+gap, h:288+gap});

		//Crop image to quadrant
		if (ev.payload.settings.quadrant == "tl") {
			processed = albumImage.crop({x: 0, y: 0, w: albumImage.width/2 - gap/2, h: albumImage.height/2 - gap/2});
		} else if (ev.payload.settings.quadrant == "tr") {
			processed = albumImage.crop({x: albumImage.width/2 + gap/2, y: 0, w: albumImage.width/2 - gap/2, h: albumImage.height/2 - gap/2});
		} else if (ev.payload.settings.quadrant == "bl") {
			processed = albumImage.crop({x: 0, y: albumImage.height/2 + gap/2, w: albumImage.width/2 - gap/2, h: albumImage.height/2 - gap/2});
		} else if (ev.payload.settings.quadrant == "br") {
			processed = albumImage.crop({x: albumImage.width/2 + gap/2, y: albumImage.height/2 + gap/2, w: albumImage.width/2 - gap/2, h: albumImage.height/2 - gap/2});
		} else {
			processed = albumImage.crop({x: 0, y: 0, w: albumImage.width, h: albumImage.height});
		}

		await ev.action.setImage(await processed.getBase64("image/png"));
	}

	//Scroll position of title, artist, album
	private async updateTitle(
		ev: WillAppearEvent<SongInfoSettings> | DidReceiveSettingsEvent<SongInfoSettings>,
		forceRefresh: boolean = false
	): Promise<void> {
		if (!ev.action.isKey()) return;
		let instance = findInstance(this.instances, ev) as Instance;
		if (!instance) return;
		if (instance.isUpdatingTitle) {
			if (forceRefresh) {
				instance.pendingTitleUpdate = true;
			}
			return;
		}

		instance.isUpdatingTitle = true;
		try {
			let text = "";
			let numShown = 0;
			const shownText = instance.ev.payload.settings.shownText ?? [];
			if (shownText.includes("title")) {
				text += this.transformText(this.title, 0, instance);
				numShown++;
			}
			if (shownText.includes("artist")) {
				if (numShown > 0) {
					text += "\n";
				}
				text += this.transformText(this.artist, 1, instance);
			}
			if (shownText.includes("album")) {
				if (numShown > 0) {
					text += "\n";
				}
				text += this.transformText(this.album, 2, instance);
			}
			if (text === instance.lastTitle) {
				return;
			}
			await ev.action.setTitle(text);
			instance.lastTitle = text;
		} finally {
			instance.isUpdatingTitle = false;
		}

		if (instance.pendingTitleUpdate && this.instances.includes(instance)) {
			instance.pendingTitleUpdate = false;
			await this.updateTitle(instance.ev, false);
		}
	}

	public transformText(text: string | undefined, indexId: number, instance: Instance): string {
		if (typeof text != "string") return "";

		let output = "";
		//Check if title needs to be scrolled
		if (text.length < 6) {
			return text;
		}

		//Get substring and pad
		if (instance.scrollIndices[indexId] < text.length) {
			output = text.substring(instance.scrollIndices[indexId], instance.scrollIndices[indexId] + 6).padEnd(6, " ");
		} else {
			output = text.substring(0, instance.scrollIndices[indexId] - text.length).padStart(6, " ");
		}

		//Increment index
		if (instance.scrollIndices[indexId] >= text.length + 5) {
			instance.scrollIndices[indexId] = 0;
		} else {
			instance.scrollIndices[indexId]++;
		}

		return output;
	}
}

/**
 * Settings for {@link SongInfo}.
 */
type SongInfoSettings = {
	shownText: string[];
	scrollSpeed: number;
	quadrant: string;
	gapComp: boolean;
};

type Instance = {
	ev: WillAppearEvent<SongInfoSettings>;
	scrollingInterval: NodeJS.Timeout | undefined;
	scrollIndices: number[];
	lastTitle: string;
	isUpdatingTitle: boolean;
	pendingTitleUpdate: boolean;
}