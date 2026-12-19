import { action, KeyDownEvent, SingletonAction, WillAppearEvent, WillDisappearEvent } from "@elgato/streamdeck";
import { PlayerStateStore } from "../common/player-state-store";

/**
 * Increase the volume
 */
@action({ UUID: "com.kimjammer.youtube-music-controller.volume-up" })
export class VolumeUp extends SingletonAction<VolumeUpSettings> {
	constructor(private readonly store: PlayerStateStore) {
		super();
	}

	override onWillAppear(ev: WillAppearEvent<VolumeUpSettings>): void {
		this.store.registerVisibleInstance(ev.action.id, ["volume"]);
	}

	override onWillDisappear(ev: WillDisappearEvent<VolumeUpSettings>): void {
		this.store.unregisterVisibleInstance(ev.action.id);
	}

	override async onKeyDown(ev: KeyDownEvent<VolumeUpSettings>): Promise<void> {
		try {
			await this.store.adjustVolume(5);
		} catch (error) {
			await ev.action.showAlert();
		}
	}
}

/**
 * Settings for {@link VolumeUp}.
 */
type VolumeUpSettings = {
};