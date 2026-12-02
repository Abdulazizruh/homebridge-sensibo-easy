<p align="center"><img src="assets/icon.png" width="120" alt="Sensibo Easy"></p>

# Sensibo Easy for Homebridge

[![npm](https://img.shields.io/npm/v/homebridge-sensibo-easy?label=npm)](https://www.npmjs.com/package/homebridge-sensibo-easy)
[![npm beta](https://img.shields.io/npm/v/homebridge-sensibo-easy/beta?label=beta)](https://www.npmjs.com/package/homebridge-sensibo-easy)
[![downloads](https://img.shields.io/npm/dt/homebridge-sensibo-easy)](https://www.npmjs.com/package/homebridge-sensibo-easy)
[![CI](https://github.com/Abdulazizruh/homebridge-sensibo-easy/actions/workflows/ci.yml/badge.svg)](https://github.com/Abdulazizruh/homebridge-sensibo-easy/actions/workflows/ci.yml)

[العربية](README.ar.md)

Sensibo air conditioners, air purifiers and air quality monitors in Apple Home, set up from one page.
Link your Sensibo account once (API key, or email and password); the plugin brings every device, its name and what it can do, and you tick what you want to see for each one.

## What you get

- **One page, no file editing.** Link the account, bring the devices, add the ones you want.
- **You choose what shows.** Under each device, a list of ticks with only what that device reports: Heat and Auto modes (Heat is off until ticked; Cool is always there), fan speed, swing, Dry, Fan Only, Light Display, humidity, filter and a **Filter cleaned** press that starts the count again, Climate React, air quality, CO2 with an alert level, room sensor motion, Home/Away, timer.
- **One command, one beep.** Changes made together in the Home app (power, mode, temperature, fan) go out as one command.
- **Two looks for an air conditioner:** an air conditioner page (fan speed with 0 = Auto, modes) or a thermostat. In both, the swing sits on a fan strip of its own, so a tap on the main tile never moves the vanes.
- **Names as in the Sensibo app.** A device is named after its room followed by what it is (`Living Door AC`, `Bed Pure`, `Bed Elements`), and each part carries that name first (`Living Door AC Fan`). A name you type in Options, or change in the Home app, stays after updates and restarts.
- **Changes apply without a restart**, after you confirm them.
- **History in Eve** (trial): temperature and humidity over time.
- **Settings kept at Sensibo** (trial): reading corrections, Climate React's limits and Pure Boost's sensitivity, from the same page.
- **Honest state.** A device that drops off shows "No Response"; the light never reads as on while the air conditioner is off.
- **Its own files only.** Everything is kept in `sensibo-easy/` inside the Homebridge storage folder; other plugins are never read or touched. The API key is never written to the log or to `config.json`.

## The settings page

Screenshots from a real setup: five air conditioners (Air and Air Pro), a Pure and an Elements.

**How devices are reached, and your devices.** Choose the way once; each device shows its name as in the Sensibo app and whether it is linked on your home network.

<img src="assets/screenshots/settings-overview.jpg" width="360" alt="The way devices are reached, and the list of air conditioners linked on the home network">

**A device's Options.** Tick what shows in Apple Home; settings kept at Sensibo itself sit below.

<img src="assets/screenshots/device-options.jpg" width="360" alt="A device's options: ticks for what shows, and settings kept at Sensibo">

**The account, once linked.** The key stays in the plugin's own folder; a button opens Sensibo's API key page.

<img src="assets/screenshots/account-linked.jpg" width="360" alt="The linked account, with buttons to bring devices again and to open Sensibo's API key page">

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
   - **API key** (the official way): the button opens [home.sensibo.com/me/api](https://home.sensibo.com/me/api); create a key, paste it, and press **Bring my devices**.
   - **Email and password** (trial): signs in the way the Sensibo app does. The password is used once and kept nowhere; only the sign-in token is kept. Sensibo documents API keys only, so this way may stop working one day.
   - **HomeKit code only, no account** (trial): for an Air, Air Pro or Pure. Search your network, type the device's HomeKit code (or read it from a photo of its QR code), and press **Link and add**. No Sensibo account is needed; the device carries the basics (power, mode, target and room temperature).

   Once linked, the section folds itself away to keep the page short.
4. Press **Add** on each device, tick what you want, and confirm.
5. Run the plugin as a child bridge and add that bridge to the Home app.

## How devices are reached

You choose one of three ways on the settings page.

| Way | What it does |
|---|---|
| Through Sensibo's cloud | Every feature of every device. A command goes out at once, and a change made on the remote or in the Sensibo app shows within seconds through Sensibo's event stream. |
| Local first, cloud as a fallback (trial) | Power, cooling or heating mode and temperature go straight to the device on your home network, faster than through the cloud. Everything else comes through the cloud, which also takes over if the local link fails. |
| Local only (trial) | Nothing is asked of Sensibo. Only linked devices work, with their basics alone. |

### The local link

**Its benefit: faster commands.** Power, mode and temperature go straight to the device on your home network instead of through Sensibo's cloud.

> **Internet still needed by the device.** In tests with their internet cut, a Sensibo Air and an Air Pro each accepted every command on the home network (power, mode, temperature) but did not send them to the air conditioner. The local link makes commands faster and keeps them off Sensibo's cloud, but the Sensibo device itself still needs the internet to carry them out. The same happened with the device added to the Home app directly, so this is how Sensibo devices behave, whatever controls them.

Sensibo Air, Air Pro and Pure carry HomeKit themselves. The plugin links to such a device on your home network with the device's own HomeKit setup code (8 digits, in the Sensibo app), then shows it in Apple Home with this plugin's names and parts.

**Linking a device, step by step.** A Sensibo device can be linked only while it is in pairing mode, which it enters for a short while after it restarts.

1. **Restart the device:** unplug the Sensibo, plug it back in, and wait until it is online again. It is now in pairing mode.
2. **Get its code from the Sensibo app:** open the device, then its settings, then **Apple HomeKit**. The page shows the **Accessory name** (for example `Sensibo-414C70`), the **Setup code** (8 digits) and a QR code.
3. **Link it in the plugin:** under the device's **Options** (or under **How to connect → HomeKit code only**), press **Search my network**. The device shows with the same name as **Accessory name**; each device's Options offer only that device, recognised by its address.
4. **Type the code**, or press **Read the code with the camera** and take a photo of the QR code, then press **Link**.

Do steps 3 and 4 soon after the restart: pairing mode closes after a while. If the device is not found, restart it again and search as soon as it is online.

- Each device in the list shows **Linked on the home network**, **Supports local link**, or **Cloud only**.
- A HomeKit device accepts one controller. Link it here **or** add it to the Home app directly, not both.
- Sensibo Sky and Elements carry no HomeKit, so they are reached through the cloud.
- Fan speed, swing, Climate React, filter and air quality always need the cloud.
- **Remove the local link** frees the device again.

The link is written in plain JavaScript inside the plugin; nothing is compiled on your Homebridge machine.

## Running beside another Sensibo plugin

This plugin has its own platform name (`SensiboEasy`), its own accessories and its own folder, so it can run beside `homebridge-sensibo-ac` while you try it. Give the devices different names so you can tell the tiles apart.

## Removing

Remove the devices on the settings page, or uninstall the plugin. **Diagnostics and data → Delete data** removes the plugin's folder, including the API key.

## Notes

Unofficial project, not affiliated with Sensibo. Sensibo is a trademark of its owner. Use of the API is subject to Sensibo's terms.

MIT licence.
