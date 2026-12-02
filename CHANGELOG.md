# Changelog

## 0.1.0-beta.2

- The up-down swing moved to the fan strip (a fan tile with speed and swing inside the accessory), in both looks. It is no longer on the air conditioner or thermostat tile, so a tap on that tile cannot move the vanes.
- Starting the swing while the air conditioner is off switches it on.
- Diagnostics show what Sensibo reports about each device's connection.

## 0.1.0-beta.1

First trial version.

- Link the account by pasting a Sensibo API key on the settings page; the key is kept in the plugin's own folder.
- Brings every device of the account with its name and abilities: Sky, Air, Air Pro, Pure, Elements and room sensors.
- Per device, a list of ticks with only what the device reports: fan speed (0 = Auto), swing up-down, swing left-right, Dry, Fan Only, Light Display, humidity, filter, Climate React, air quality, CO2, room sensor motion and temperature, feels-like temperature, Home/Away. Timer and Sync are offered as trial parts.
- Air conditioner look or thermostat look, chosen once for all air conditioners.
- Changes made together go out as one command.
- Options apply without restarting the bridge, after a confirmation step.
- A device that drops off shows "No Response".
- Settings page in English and Arabic.
- Devices are reached through Sensibo's cloud in this version. The local link for Air, Air Pro and Pure follows in a later trial version.
