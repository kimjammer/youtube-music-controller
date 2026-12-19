import {action, KeyDownEvent, SingletonAction, WillAppearEvent, WillDisappearEvent} from "@elgato/streamdeck";
import {ApiClient} from "../common/api-client";
import {Endpoints} from "../common/endpoints";
import {WsClient} from "../common/ws-client";
import {DataTypes, PlayerInfoData, VolumeChangedData} from "../common/api-types";
import {findInstanceIndex} from "../common/utils";

type VolumeResponse = {
	state: number,
	isMuted: boolean
}

/**
 * Toggles mute
 */
@action({ UUID: "com.kimjammer.youtube-music-controller.toggle-mute" })
export class ToggleMute extends SingletonAction<ToggleMuteSettings> {
	private instances: Instance[] = [];

	constructor(wsClient: WsClient) {
		super();
		wsClient.subscribe(DataTypes.PlayerInfo, this.onPlayerInfo.bind(this));
		wsClient.subscribe(DataTypes.VolumeChanged, this.onVolumeChanged.bind(this));
	}

	override async onWillAppear(ev: WillAppearEvent<ToggleMuteSettings>): Promise<void> {
		// Add or replace current instance in list (deduplicated by action ID)
		let instance: Instance = {
			ev: ev,
		};
		const existingIndex = findInstanceIndex(this.instances, ev);
		if (existingIndex != null && existingIndex >= 0) {
			this.instances[existingIndex] = instance;
		} else {
			this.instances.push(instance);
		}

		let volumeStatus: VolumeResponse = await ApiClient.get(Endpoints.Volume);
		if (!this.instances.includes(instance)) return;
		await this.updateImage(volumeStatus.isMuted);
	}

	override onWillDisappear(ev: WillDisappearEvent<ToggleMuteSettings>): void {
		const instanceIndex = findInstanceIndex(this.instances, ev);
		if (instanceIndex == null || instanceIndex < 0) return;

		// Remove instance from list
		this.instances.splice(instanceIndex, 1);
	}

	override async onKeyDown(ev: KeyDownEvent<ToggleMuteSettings>): Promise<void> {
		try {
			await ApiClient.post(Endpoints.ToggleMute);
		} catch (error) {
			await ev.action.showAlert();
		}
	}

	private async onPlayerInfo(data: PlayerInfoData): Promise<void> {
		await this.updateImage(data.muted);
	}

	private async onVolumeChanged(data: VolumeChangedData): Promise<void> {
		await this.updateImage(data.muted);
	}

	private async updateImage(state: boolean) {
		for (let instance of [...this.instances]) {
			if (!this.instances.includes(instance)) continue;
			if (!instance.ev.action.isKey()) continue;
			if (state) {
				await instance.ev.action.setImage("imgs/actions/volume-mute/volume-mute");
			} else {
				await instance.ev.action.setImage("imgs/actions/volume-unmute/volume-unmute");
			}
		}
	}
}

/**
 * Settings for {@link ToggleMute}.
 */
type ToggleMuteSettings = {
};

type Instance = {
	ev: WillAppearEvent<ToggleMuteSettings>;
}