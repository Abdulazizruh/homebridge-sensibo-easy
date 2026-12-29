<p align="center"><img src="https://raw.githubusercontent.com/Abdulazizruh/homebridge-sensibo-easy/main/assets/icon.png" width="120" alt="Sensibo Easy"></p>

# Sensibo Easy for Homebridge

<p align="center">
<a href="https://github.com/homebridge/plugins/wiki/Certified-by-Homebridge"><img alt="certified by homebridge" src="https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/homebridge/plugins/latest/assets/badges/homebridge-sensibo-easy.json&style=flat"></a>
<a href="https://www.npmjs.com/package/homebridge-sensibo-easy"><img alt="npm version" src="https://badgen.net/npm/v/homebridge-sensibo-easy"></a>
<a href="https://github.com/Abdulazizruh/homebridge-sensibo-easy/actions/workflows/ci.yml"><img alt="tests" src="https://github.com/Abdulazizruh/homebridge-sensibo-easy/actions/workflows/ci.yml/badge.svg"></a>
<br>
<a href="https://www.npmjs.com/package/homebridge-sensibo-easy"><img alt="downloads a month" src="https://badgen.net/npm/dm/homebridge-sensibo-easy"></a>
<a href="https://www.npmjs.com/package/homebridge-sensibo-easy"><img alt="total downloads" src="https://badgen.net/npm/dt/homebridge-sensibo-easy"></a>
<br>
<a href="https://github.com/Abdulazizruh/homebridge-sensibo-easy/stargazers"><img alt="stars" src="https://badgen.net/github/stars/Abdulazizruh/homebridge-sensibo-easy"></a>
<a href="https://github.com/Abdulazizruh/homebridge-sensibo-easy/issues"><img alt="open issues" src="https://badgen.net/github/open-issues/Abdulazizruh/homebridge-sensibo-easy"></a>
<a href="https://github.com/Abdulazizruh/homebridge-sensibo-easy/blob/main/LICENSE"><img alt="license" src="https://badgen.net/npm/license/homebridge-sensibo-easy"></a>
<br>
<a href="https://github.com/Abdulazizruh/homebridge-sensibo-easy/commits/main"><img alt="last commit" src="https://badgen.net/github/last-commit/Abdulazizruh/homebridge-sensibo-easy"></a>
<br>
<a href="https://nodejs.org"><img alt="node" src="https://badgen.net/npm/node/homebridge-sensibo-easy"></a>
<br>
<a href="https://github.com/Abdulazizruh/homebridge-sensibo-easy#matter-optional"><img alt="Matter: supported, alone or beside HomeKit" src="https://badgen.net/badge/Matter/supported%2C%20alone%20or%20beside%20HomeKit/blue"></a>
<a href="https://github.com/Abdulazizruh/homebridge-sensibo-easy#in-the-home-app"><img alt="HomeKit" src="https://badgen.net/badge/HomeKit/supported/blue"></a>
</p>

[العربية](README.ar.md)

Sensibo air conditioners, air purifiers and air quality monitors in Apple Home, set up from one page.
**HomeKit and Matter:** the same devices can also be shown over Matter (Homebridge 2) for Google Home, Alexa, SmartThings and others, next to HomeKit or instead of it. See [Matter](#matter-optional).
Link your Sensibo account once (API key, or email and password); the plugin brings every device, its name and what it can do, and you tick what you want to see for each one.

Three ways to link:

| Way | What you get |
|---|---|
| **API key** or **email and password** | Every device on the account with every feature: fan speed, swing, air quality, filter, Climate React and the rest. |
| **+ HomeKit code** (Air, Air Pro, Pure) | On top of the account: power, mode and temperature go straight to the device on your home network, so commands go out faster (about 1.3 s against 2–3 s through the cloud in our tests), and changes made on the remote or in the Sensibo app show at once. |
| **HomeKit code only, no account** | The basics on the home network: power, mode and temperature. |

Either way, a Sensibo carries out a command only while it has its own internet connection: the home network makes sending faster, it does not replace the device's link to Sensibo.

## What you get

- **One page, no file editing.** Link the account, bring the devices, add the ones you want.
- **Matter too, if you want it.** With Homebridge 2, the same devices can be shown over Matter for Google Home, Alexa, SmartThings and others, next to HomeKit or instead of it, with the same names, parts and options. HomeKit is not changed by it.
- **You choose what shows.** Under each device, a list of ticks with only what that device reports: Heat and Auto modes (Heat is off until ticked; Cool is always there), fan speed, swing, Dry, Fan Only, Light Display, humidity, filter and a **Filter cleaned** press that starts the count again, Climate React, air quality, CO2 with an alert level, room sensor motion, Home/Away, timer.
- **One command, one beep.** Changes made together in the Home app (power, mode, temperature, fan) go out as one command.
- **Two looks for an air conditioner:** an air conditioner page (fan speed in the Sensibo app's order with Auto at 100 %, modes) or a thermostat. In both, the swing sits on a fan strip of its own, so a tap on the main tile never moves the vanes.
- **Names as in the Sensibo app.** A device is named after its room followed by what it is (`Living Door AC`, `Bed Pure`, `Bed Elements`), and each part carries that name first (`Living Door AC Fan`). A name you type in Options, or change in the Home app, stays after updates and restarts.
- **Changes apply without a restart**, after you confirm them.
- **History in Eve**: temperature and humidity over time.
- **Settings kept at Sensibo**: reading corrections, plus Climate React's limits and Pure Boost's sensitivity (these two still trials), from the same page.
- **Honest state.** A device that drops off shows "No Response"; the light never reads as on while the air conditioner is off.
- **Its own files only.** Everything is kept in `sensibo-easy/` inside the Homebridge storage folder; other plugins are never read or touched. The API key is never written to the log or to `config.json`.

## The settings page

Screenshots from a real setup: five air conditioners (Air and Air Pro), a Pure and an Elements.

**Your devices at a glance.** Version, mode and how many devices are connected at the top; setup folds away once complete. Each device shows its room temperature and humidity, whether it is linked on your home network, and what it is doing now ("Cool to 22°"); an Elements shows its air quality and CO2. The list keeps itself up to date while the page is open.

<img src="https://raw.githubusercontent.com/Abdulazizruh/homebridge-sensibo-easy/main/assets/screenshots/settings-overview.jpg" width="360" alt="Badges for version, mode and connected devices, setup folded, and the devices in groups with their live state">

**A device's options.** Tick what shows in Apple Home; settings kept at Sensibo, the home-network link and Remove sit below, apart from each other.

<img src="https://raw.githubusercontent.com/Abdulazizruh/homebridge-sensibo-easy/main/assets/screenshots/device-options.jpg" width="360" alt="A device's options: ticks for what shows, settings kept at Sensibo, the home-network link and Remove">

**Setup, opened.** The way devices are reached, the optional speed test, and the linked account with a button to Sensibo's API key page.

<img src="https://raw.githubusercontent.com/Abdulazizruh/homebridge-sensibo-easy/main/assets/screenshots/settings-setup.jpg" width="360" alt="Setup opened: the reach mode, the speed test, and the linked account">

## In the Home app

**An air conditioner's room.** The air conditioner, its fan strip, and the air quality and CO2 of an Air Pro.

<img src="https://raw.githubusercontent.com/Abdulazizruh/homebridge-sensibo-easy/main/assets/screenshots/home-room.jpg" width="240" alt="A room in the Home app: the air conditioner tile, its fan strip, air quality and CO2">

**Inside the air conditioner's tile.** Fan speed, filter condition and life, and humidity on one page. The fan slider jumps from speed to speed in the Sensibo app's order: Quiet 0, Low 25, Medium 50, High 75, Auto 100.

<img src="https://raw.githubusercontent.com/Abdulazizruh/homebridge-sensibo-easy/main/assets/screenshots/home-ac.jpg" width="240" alt="The air conditioner's page: fan speed, filter condition and life, humidity">

**The fan strip.** Manual or Auto above the speed, and the up-down swing.

<img src="https://raw.githubusercontent.com/Abdulazizruh/homebridge-sensibo-easy/main/assets/screenshots/home-fan.jpg" width="240" alt="The fan strip's page: Manual and Auto above the speed slider, and Oscillate">

**An Elements.** The same air quality word as the Sensibo app, PM2.5 and volatile organic compounds.

<img src="https://raw.githubusercontent.com/Abdulazizruh/homebridge-sensibo-easy/main/assets/screenshots/home-elements.jpg" width="240" alt="An Elements in the Home app: the air quality word, PM2.5 and volatile organic compounds">

### Air quality: Sensibo's own limits

The air quality word in Apple Home is the one the Sensibo app gives, judged by the limits the Sensibo app shows for each reading. An Elements gives its own score, which is used as it is; any other device is judged by the worst of its readings.

| Reading | Good | Moderate | High | In Apple Home |
|---|---|---|---|---|
| Air quality score (Elements) | 0–100 | 100–150 | 150+ | the air quality word |
| TVOC | 0–500 ppb | 500–1,500 ppb | 1,500+ ppb | volatile organic compounds, in µg/m³ (1 ppb ≈ 4.57 µg/m³) |
| PM2.5 | 0–25 µg/m³ | 25–75 µg/m³ | 75+ µg/m³ | PM2.5, as it is |
| CO2 | below 1,000 ppm | 1,000–2,000 ppm | 2,000+ ppm | its own tile; "detected" above the alert you set (1,500 ppm unless changed) |
| Ethanol | 0–10 ppm | 10–20 ppm | 20+ ppm | counted in the word; Apple Home has no place for ethanol itself |

Sensibo's words in Apple Home's: **Good** is Good, **Moderate** is Fair, **High** is Poor. A Pure gives its own index (good, moderate, bad), shown the same way.

## Devices

| Device | In Apple Home |
|---|---|
| Sensibo Sky | Air conditioner, humidity, Climate React, timer |
| Sensibo Air | The same, plus room sensor motion and filter |
| Sensibo Air Pro | The same, plus air quality and CO2 |
| Sensibo Pure | Air purifier with speed, Pure Boost, light, air quality, filter |
| Sensibo Elements | Temperature, humidity, air quality (PM2.5, VOC) and CO2 |
| Room sensor | Motion, with the Air it is attached to |

## Setup

1. Install **Sensibo Easy** from the Homebridge plugins page and open its settings.
2. Choose how your devices are reached.
3. Under **How to connect**, pick a way:
   - **API key** (the official way): the button opens Sensibo's website, [home.sensibo.com/webapp/settings](https://home.sensibo.com/webapp/settings). Sign in with your Sensibo app's email and password; under **Account**, press **Manage** next to **API keys**; type a name for the key (for example Homebridge), press **Add API Key** and copy the key that appears; paste it back here and press **Bring my devices**. One key covers every device on your account; delete it on the same page to end the link.
   - **Email and password**: signs in the way the Sensibo app does. The password is used once and kept nowhere; only the sign-in token is kept. Sensibo documents API keys only, so this way may stop working one day.
   - **HomeKit code only, no account**: for a Sensibo Air, Air Pro or Pure, when you would rather not link a Sensibo account. Basics only: power, mode and temperature, on the home network. Fan speed, swing, air quality, the filter and the rest need an account. The plugin needs no account, but the device itself still needs its own internet connection to carry out commands. Search, pick the device, type its HomeKit code (where to find it: [How devices are reached](#how-devices-are-reached)), and it is added.

   Once linked, the section folds itself away to keep the page short.
4. Press **Add** on each device, tick what you want, and confirm.
5. Run the plugin as a child bridge and add that bridge to the Home app.

## How devices are reached

You choose one of three ways on the settings page.

| Way | What it does |
|---|---|
| Through Sensibo's cloud | Every feature of every device. A command goes out at once, and a change made on the remote or in the Sensibo app shows within seconds through Sensibo's event stream. |
| Local first, cloud as a fallback | Optional: speeds up commands. Power, mode and temperature go straight to the device; the rest through the cloud. Internet still required. |
| Local only (basics) | Power, mode and temperature on the home network only; the other parts stay in the Home app and show No Response. The plugin asks nothing of Sensibo's cloud, but each device still needs its own internet connection to carry out commands. |

### The local link

**Optional: it speeds up commands. Internet still required:** Sensibo Air and Air Pro carry out commands only while online (tested with the plugin and with the Home app directly). To check the gain on your own devices, tick **Speed test** under Local first: commands take turns between the two ways, and the log shows each one's time. The settings page shows each way on its own, with how many were done and why the rest were not (refused, not confirmed by Sensibo in time, or left out because another change arrived at the same moment).

**When the internet is down.** A device takes a command on the home network even when it cannot reach Sensibo, and may carry it out only once it is back. The Home app shows what the device itself reports, and the log says the command is not confirmed yet. When the device is back, the plugin checks Sensibo's report: it says so when Sensibo reports the change, and warns with both values if Sensibo still reports something else two minutes later. The diagnostics report lists a change still waiting.

Sensibo Air, Air Pro and Pure carry HomeKit themselves. The plugin links to such a device on your home network with the device's own HomeKit setup code (8 digits, in the Sensibo app), then shows it in Apple Home with this plugin's names and parts.

**Linking a device, step by step.** A Sensibo device can be linked only while it is in pairing mode, which it enters for a short while after it restarts.

1. **Restart the device:** unplug the Sensibo, plug it back in, and wait until it is online again. It is now in pairing mode.
2. **Get its code from the Sensibo app:** open the device, then its settings, then **Apple HomeKit**. The page shows the **Accessory name** (for example `Sensibo-A1B2C3`), the **Setup code** (8 digits) and a QR code.

   <img src="https://raw.githubusercontent.com/Abdulazizruh/homebridge-sensibo-easy/main/assets/screenshots/homekit-code.jpg" width="240" alt="The Sensibo app's Apple HomeKit page: accessory name, setup code and QR code (hidden here)">
3. **Link it in the plugin:** under the device's **Options**, press **Search my network**. The device shows with the same name as **Accessory name**; each device's Options offer only that device, recognised by its address.
4. **Type the code**, or press **Read the code with the camera** and take a photo of the QR code, then press **Link**.

Do steps 3 and 4 soon after the restart: pairing mode closes after a while. If the device is not found, restart it again and search as soon as it is online.

- Each device in the list shows **home network** (linked), **Supports local link**, or **Cloud only**.
- A HomeKit device accepts one controller. Link it here **or** add it to the Home app directly, not both.
- Sensibo Sky and Elements carry no HomeKit, so they are reached through the cloud.
- Fan speed, swing, Climate React, filter and air quality always need the cloud.
- **Remove the local link** frees the device again.

The link is written in plain JavaScript inside the plugin; nothing is compiled on your Homebridge machine.

## Matter (optional)

Homebridge 2 can run a Matter server next to HomeKit for each bridge. Where it is switched on for this plugin's bridge, the same devices can be shown over Matter too, for Apple Home, Google Home, Alexa, SmartThings and other Matter controllers. HomeKit stays exactly as it is until you choose otherwise.

1. In Homebridge: **Plugins**, this plugin, **Settings**, **Child Bridge Settings**, tick **Enable Matter**, save and restart the bridge.
2. In this plugin's settings page, under **Matter (optional)**, choose how all devices are shown: **HomeKit** (as always), **HomeKit and Matter**, or **Matter alone**. Any single device can have its own choice under **Shown through** in its Options, where a table says how each of its parts is shown.
3. Link the Matter bridge from the other app with the pairing code Homebridge shows under this plugin's **Bridge Settings**.

<p align="center"><img src="https://raw.githubusercontent.com/Abdulazizruh/homebridge-sensibo-easy/main/assets/screenshots/matter-choice.png" width="300" alt="The Matter section of the settings page: HomeKit, HomeKit and Matter, or Matter alone"> <img src="https://raw.githubusercontent.com/Abdulazizruh/homebridge-sensibo-easy/main/assets/screenshots/matter-device.png" width="300" alt="A device's Options: shown through HomeKit and Matter, its parts in one accessory, and a table of how each part is shown over Matter"></p>

**How to tell Matter is on.** On Homebridge's Status page, each bridge has two marks: Homebridge's own for HomeKit, and the Matter mark next to it. The Matter mark turns green for **Sensibo Easy** once Matter is switched on for its bridge and running.

<p align="center"><img src="https://raw.githubusercontent.com/Abdulazizruh/homebridge-sensibo-easy/main/assets/screenshots/matter-bridge-status.png" width="340" alt="Homebridge's Status page: the Matter mark next to Sensibo Easy is green"></p>

**Name it when you add it.** Homebridge gives the Matter bridge the same name as the HomeKit one (`Sensibo Easy`), and a plugin cannot change that. When the app asks for a name while adding it, type `Sensibo Easy Matter`, so the two bridges are told apart at a glance.

**Adding the bridge to a second system.** A Matter bridge can be linked to several systems at once. Once it is in Apple Home, open the Home app, **Home Settings**, **Home Hubs & Bridges**, choose **Sensibo Easy Matter**, and tap **Turn On Pairing Mode**: the Home app shows a new code, which you enter in the other app (Alexa, Google Home, SmartThings and so on). The same works the other way round, from the other app's own "share" or "link another app" option.

<p align="center"><img src="https://raw.githubusercontent.com/Abdulazizruh/homebridge-sensibo-easy/main/assets/screenshots/matter-pairing-mode.png" width="300" alt="The Matter bridge in the Home app, with Turn On Pairing Mode marked: it gives a code for linking the bridge to a second system"></p>

There is one device and one state: the name, the parts you ticked and the options are the same either way, a change from one side shows on the other, and a command from Matter follows the same rules as one from HomeKit (the remote's own modes, temperature range and step, speeds in the Sensibo app's order, and the way of reaching the device you chose).

Temperature over Matter moves in whole degrees by default; on a remote that takes half degrees you can choose half a degree for each AC in its options. Matter has no step of its own, so Apple Home moves its dial half a degree at a time over Matter: with whole degrees, each tap goes to the next whole degree up or down, and the dial settles on it a moment later. HomeKit keeps its own step.

| Device | Over Matter |
|---|---|
| Air conditioner (Air, Air Pro, Sky) | A room air conditioner: on and off, Cool, Heat where ticked, Auto where Heat is ticked too, the temperature, the room temperature and humidity, and the fan speeds with Auto. Dry and Fan only are modes for the apps that show them, and switches too. The up-down swing is a switch. With it: the switches you ticked (Light Display, Climate React, Timer, Sync, Filter cleaned), air quality with CO2, Feels Like, occupancy and room sensors. |
| Pure | A fan, until Homebridge offers Matter's air purifier: on and off with its speeds. With it: air quality (PM2.5), its light, Pure Boost. |
| Elements | One air quality sensor holding air quality, CO2, PM2.5, VOC, temperature and humidity. |
| HomeKit only | The filter's state and the Eve history: Matter has no place for them in these device types. |

A device and its parts are one accessory over Matter, as in HomeKit; in its Options it can be set to show each part as its own accessory. A device shown both ways and linked to Apple Home both ways appears there twice. **Matter alone** takes the device out of HomeKit: in Apple Home it comes back as a new accessory, so its room, scenes and automations are set again, and the HomeKit-only parts are not shown. For Apple Home, HomeKit remains the fuller way; Matter is there for the other systems, or next to it.

Ticking or unticking a part that is shown over Matter adds the device again there (the other app sees a new accessory, so its room and automations are set once more); the settings page says so before you save. HomeKit is not affected by this.

Homebridge's Matter support is new and is not certified; some apps warn about that when linking. How each app draws an air conditioner differs, and this was built against Homebridge's own Matter server: tell us what you see in yours.

## Integration with desktop apps

A desktop app that runs Homebridge and this plugin in its own process can read and change every property of each device, those not ticked for the Home app too. The plugin offers this through one optional file, `src/hostControl.js`:

- It works only when such an app is there (it puts `globalThis.easyBridge` in the process before the plugin loads). In Homebridge itself it does nothing.
- It opens no connection of its own and writes no file. Values come from what the plugin already holds, and commands go the same way as from the Home app.
- It changes nothing in HomeKit, in Matter or in the settings, has no setting of its own and writes nothing to the log.
- The app calls `list()`, `set(id, key, value)` and, optionally, `onChange(callback)` on the provider the plugin registers with `globalThis.easyBridge.register('homebridge-sensibo-easy', provider)`.

## Running beside another Sensibo plugin

This plugin has its own platform name (`SensiboEasy`), its own accessories and its own folder, so it can run beside `homebridge-sensibo-ac` while you try it. Give the devices different names so you can tell the tiles apart.

**Moving over from another Sensibo plugin, one room at a time:**

1. Keep the other plugin running. Here, press **Add** on one device only and give it a name you will recognise.
2. It arrives in the Home app as a new accessory: put it in its room. Scenes and automations do not follow it by themselves, so add it to the ones you want and try it for a few days.
3. Happy with it: remove that device from the other plugin's settings (or turn the other plugin's copy off), and move the scenes and automations that used it. Then the next room.
4. Going back is the same in reverse: remove the device here (its tiles leave the Home app), and the other plugin's copy keeps working as before, since nothing of it was touched.

## Troubleshooting

**A part shows No Response in the Home app, yet it is turned off on the settings page** (for example Feels Like, or a separate Humidity tile after humidity moved inside the AC's tile). The plugin removed it; the Home app is still showing its own saved copy. The Eve app shows what the plugin really offers, so you can check there. The plugin already tells the Home app twice more, a little after a part is removed. If it still shows, try these in order and stop at the one that works:

1. On the settings page, under **Diagnostics and data**, press **Refresh the Home app**: every accessory is read again, with nothing to restart and nothing lost. Then close the Home app fully and open it again.
2. Restart your home hub (HomePod or Apple TV): it keeps its own copy of each accessory's parts.
3. Tick the part, press **Update configuration**, wait ten seconds, untick it and press **Update configuration** again. This makes the Home app fetch the list afresh, and it worked in our tests.
4. Only if it is still there: in Homebridge, remove that one accessory from the cached accessories (Settings → Remove single cached accessory) and restart this plugin's bridge. The accessory comes back as new, so put it back in its room and its scenes and automations.
5. The last resort: remove this plugin's bridge from the Home app and add it again. Every accessory of the bridge comes back as new, with its room, scenes and automations to set again.

**An air conditioner shows as a fan or a switch in the Home app** (or an Elements as a humidity sensor). The Home app draws a device by its lowest-numbered part, and the numbers are given once and kept. A main part made after the others (after **How an air conditioner looks** was changed, or a monitor's temperature was turned off and on again) has a higher number than they have. The plugin sees this, says it once in the log and lists the devices on the settings page, under **Diagnostics and data**. It changes nothing by itself. Press **Refresh the Home app and put these right** there:

- What it does: for the listed devices only, the other parts (fan strip, switches, sensors) are taken out and made again a few seconds later, so the main part is the first.
- What stays: the device itself, its room and its name, automations that use the main part, and everything on Matter.
- What goes: a name you typed in the Home app for one of those other parts, and automations and scenes that use one. Set them again in the Home app.

**A tile changed and went back half a minute later.** Neither the home network nor Sensibo's cloud carried the command, so it was tried once more after 20 seconds, and that failed too. The Home app had been answered after two seconds and the tile stayed as asked meanwhile. The log has one warning for it, with the reasons. A scene or automation holding that command counts as done in the Home app even so. The second try is not made when a newer command came for the device, when the device reported a change made meanwhile, or when the device, asked just before, already does what was asked or cannot be asked at all.

## Removing

Remove the devices on the settings page, or uninstall the plugin. **Diagnostics and data → Delete data** removes the plugin's folder, including the API key.

## Notes

Something not working? [Open an issue](https://github.com/Abdulazizruh/homebridge-sensibo-easy/issues) with your Homebridge and Node.js versions and the report from the settings page (**Diagnostics and data**: it carries no key, no address and short IDs only).

Unofficial project, not affiliated with Sensibo. Sensibo is a trademark of its owner. Use of the API is subject to Sensibo's terms.

MIT licence.
