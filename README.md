<p align="center"><img src="assets/icon.png" width="120" alt="Sensibo Easy"></p>

# Sensibo Easy for Homebridge

[![npm](https://img.shields.io/npm/v/homebridge-sensibo-easy?label=npm)](https://www.npmjs.com/package/homebridge-sensibo-easy)
[![npm beta](https://img.shields.io/npm/v/homebridge-sensibo-easy/beta?label=beta)](https://www.npmjs.com/package/homebridge-sensibo-easy)
[![downloads](https://img.shields.io/npm/dt/homebridge-sensibo-easy)](https://www.npmjs.com/package/homebridge-sensibo-easy)
[![CI](https://github.com/Abdulazizruh/homebridge-sensibo-easy/actions/workflows/ci.yml/badge.svg)](https://github.com/Abdulazizruh/homebridge-sensibo-easy/actions/workflows/ci.yml)

[العربية](README.ar.md)

Sensibo air conditioners, air purifiers and air quality monitors in Apple Home, set up from one page.
Paste your Sensibo API key once; the plugin brings every device, its name and what it can do, and you tick what you want to see for each one.

## What you get

- **One page, no file editing.** Link the account, bring the devices, add the ones you want.
- **You choose what shows.** Under each device, a list of ticks with only what that device reports: fan speed, swing, Dry, Fan Only, Light Display, humidity, filter, Climate React, air quality, CO2, room sensor motion, Home/Away, timer.
- **One command, one beep.** Changes made together in the Home app (power, mode, temperature, fan) go out as one command.
- **Two looks for an air conditioner:** an air conditioner page (fan speed with 0 = Auto, modes) or a thermostat. In both, the swing sits on a fan strip of its own, so a tap on the main tile never moves the vanes.
- **Names stay yours.** Each part carries the device's name first (`Majlis AC Dry`), and a name you change in the Home app stays after updates and restarts.
- **Changes apply without a restart**, after you confirm them.
- **Honest state.** A device that drops off shows "No Response"; the light never reads as on while the air conditioner is off.
- **Its own files only.** Everything is kept in `sensibo-easy/` inside the Homebridge storage folder; other plugins are never read or touched. The API key is never written to the log or to `config.json`.

## The settings page

A real setup: five air conditioners (Air and Air Pro), a Pure and an Elements, brought from the account and added with a press each.

<img src="assets/screenshots/settings-page.jpg" width="360" alt="The settings page with the account linked and seven devices added">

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
3. Open [home.sensibo.com/me/api](https://home.sensibo.com/me/api), create an API key, paste it, and press **Bring my devices**.
4. Press **Add** on each device, tick what you want, and confirm.
5. Run the plugin as a child bridge and add that bridge to the Home app.

## How devices are reached

Sensibo devices are controlled through Sensibo's cloud. A command goes out at once. A change made on the remote or in the Sensibo app shows within a minute, and at once when you open the Home app.

A local link for the models that carry HomeKit themselves (Air, Air Pro, Pure) is planned as a trial in a coming version, with the cloud as a fallback.

## Running beside another Sensibo plugin

This plugin has its own platform name (`SensiboEasy`), its own accessories and its own folder, so it can run beside `homebridge-sensibo-ac` while you try it. Give the devices different names so you can tell the tiles apart.

## Removing

Remove the devices on the settings page, or uninstall the plugin. **Diagnostics and data → Delete data** removes the plugin's folder, including the API key.

## Notes

Unofficial project, not affiliated with Sensibo. Sensibo is a trademark of its owner. Use of the API is subject to Sensibo's terms.

MIT licence.
