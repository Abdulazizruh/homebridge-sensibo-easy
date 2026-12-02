# Third-party notices

This plugin ships with three dependencies:

- `@homebridge/plugin-ui-utils` (MIT), by the Homebridge project.
- `fast-srp-hap` (MIT), the SRP step of HomeKit pairing.
- `bonjour-service` (MIT), to find HomeKit devices on the home network.

A trimmed copy of `fakegato-history` 0.6.7 by simont77 (MIT) is kept in `src/vendor/fakegato` for the Eve history, without its Google Drive storage. Its licence is in that folder.

The settings page carries `jsQR` 1.4.0 (Apache-2.0) to read a HomeKit code from a photo; its licence is beside it in `homebridge-ui/public`.

The list of abilities shown in HomeKit was informed by two open-source projects, whose code is not included here:

- `homebridge-sensibo-ac` by nitaybz (MIT).
- The Sensibo integration of Home Assistant and its library `pysensibo` (Apache-2.0 / MIT).

Sensibo is a trademark of its owner. This project is not affiliated with Sensibo.
