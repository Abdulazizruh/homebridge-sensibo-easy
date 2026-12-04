/** Names that must stay unique to this plugin, so it can never collide with
 * homebridge-sensibo-ac or any other Sensibo plugin. */
export const PLUGIN_NAME = 'homebridge-sensibo-easy';
export const PLATFORM_NAME = 'SensiboEasy';
/** Folder inside the Homebridge storage path that holds everything this plugin writes. */
export const STORAGE_DIR_NAME = 'sensibo-easy';
/** Namespace for accessory UUIDs. Never reuse another plugin's seed. */
export const UUID_NAMESPACE = 'homebridge-sensibo-easy:device:';

/** Sensibo's public API, as documented at https://sensibo.github.io */
export const API_BASE = 'https://home.sensibo.com/api/v2';
/** Where the owner makes an API key. */
// Sensibo's web app settings, where Account → API keys → Manage leads to the keys. Its address opens in the
// browser on an iPhone too; the key page's own address (home.sensibo.com/me/api) opens the Sensibo app there,
// which has no API key page.
export const API_KEY_PAGE = 'https://home.sensibo.com/webapp/settings';

/** How often every device is read from the account. Sensibo asks integrations to stay near a minute. */
export const POLL_MS = 60_000;
/** While the event stream is open, changes arrive by themselves and everything is read only this often. */
export const SLOW_POLL_MS = 15 * 60_000;
/** Opening the Home app reads again, but not more often than this. */
export const FRESH_MS = 5_000;
/** Several changes made together in the Home app go out as one command (one beep). */
export const COMMAND_GATHER_MS = 250;

export const MODES = ['cloud', 'hybrid', 'local'];
/** The modes that work in this version. */
export const MODES_READY = ['cloud', 'hybrid', 'local'];
