import { action, KeyDownEvent, SingletonAction, WillAppearEvent, WillDisappearEvent } from "@elgato/streamdeck";
import { PlayerStateStore } from "../common/player-state-store";

/**
 * Decrease the volume
 */
@action({ UUID: "com.kimjammer.youtube-music-controller.volume-down" })
export class VolumeDown extends SingletonAction<VolumeDownSettings> {
	constructor(private readonly store: PlayerStateStore) {
		super();
	}

	override onWillAppear(ev: WillAppearEvent<VolumeDownSettings>): void {
		this.store.registerVisibleInstance(ev.action.id, ["volume"]);
	}

	override onWillDisappear(ev: WillDisappearEvent<VolumeDownSettings>): void {
		this.store.unregisterVisibleInstance(ev.action.id);
	}

	override async onKeyDown(ev: KeyDownEvent<VolumeDownSettings>): Promise<void> {
		try {
			await this.store.adjustVolume(-5);
		} catch (error) {
			await ev.action.showAlert();
		}
	}
}

/**
 * Settings for {@link VolumeDown}.
 */
type VolumeDownSettings = {
};