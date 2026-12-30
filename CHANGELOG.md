# Changelog

## 1.3.2

- The air conditioner tile now shows the unit as on whenever it runs in Cool, Heat or Auto, also in a mode that is not ticked for the tile (Heat is not ticked by default). Before, a unit started in Heat from the remote showed as "Off" in Apple Home, and "turn off" from the tile or from an automation sent nothing, so the unit kept heating. Now it shows as on and heating, and "off" always reaches it. The same holds for the thermostat look.
- Dry and Fan Only still keep to their own switches where those are shown. Where a switch is not shown, the main tile answers for that mode too: on while the unit runs in it, and "off" stops it.
- Thanks to the Homebridge team for the review that found this.

## 1.3.1

- The plugin is now Certified by Homebridge. The README, in English and Arabic, shows the badge, which follows the result of each new version by itself, with the version, tests, downloads, stars, open issues, licence, last change, Node.js, Matter and HomeKit badges beside it.
- Nothing else changes: over HomeKit and over Matter the plugin works as in 1.3.0.

## 1.3.0

- Over Matter (for Matter users): the temperature moves in whole degrees by default, on every AC. Matter has no step of its own, so Apple Home moves its dial half a degree at a time over Matter; each tap now goes to the next whole degree up or down, and the dial settles on it a moment later. Before, a tap down (24 to 23.5) was rounded back to 24 and did nothing.
- New option for each AC whose remote takes half degrees, in its options under Matter: "Temperature step over Matter", whole degrees (the default) or half a degree. It applies without a restart and adds nothing again over Matter.
- HomeKit is unchanged: its dial keeps the remote's step, or the whole degrees chosen for it.

## 1.2.2

- The Easy Bridge code is now one file, `src/hostControl.js`, which says at its top what it is: an optional interface for desktop apps that run Homebridge and this plugin inside themselves. It works only when such an app is there, opens no connection and writes no file. The rest of the plugin calls it from one line.
- The README, in English and Arabic, has a short section on it: "Integration with desktop apps".
- Nothing about the app is written to the plugin's log any more (1.2.0 and 1.2.1 wrote one line when the app took the devices, and one when it could not). There is no setting for it on the settings page or in the configuration.
- In Homebridge, over HomeKit and over Matter, nothing changes.

## 1.2.1

- Inside the Easy Bridge app only: whatever the app puts in place for the plugin is read with care, so an app that is not ready, or a broken hand-over, is said in the log and never stops the plugin's start. In Homebridge itself, over HomeKit and over Matter, nothing changes.

## 1.2.0

- For the Easy Bridge app, which runs Homebridge and this plugin inside itself: the plugin offers it every property each device has, those not ticked for the Home app too, so the app can show and change them.
  - Air conditioners: power, target temperature, every mode the remote has, every fan speed and swing position of the current mode, Light Display, Climate React and the timer. Pure: power, speed, light and Pure Boost.
  - Readings: temperature, humidity, feels-like, filter life, and on Air Pro and Elements IAQ, TVOC, PM2.5, CO2 and ethanol with the air-quality word Sensibo gives.
  - Values are what the plugin already holds: the device and Sensibo are not asked again. Commands go the way a command from the Home app goes (gathered into one, the second try, the link already open), and a part only Sensibo's cloud carries is refused while the cloud cannot reach the device.
  - A device linked by its HomeKit code alone offers only what reaches it on the home network.
- In Homebridge itself nothing changes: the plugin does this only when the app is there.
- Over Matter (for Matter users): nothing changes in what Matter shows or how it is controlled, and no Matter accessory or part is added, removed or renamed. A change made from the Easy Bridge app reaches Matter controllers (Apple Home, Google Home, Alexa, SmartThings) as a change made from the Home app does. A device shown over Matter alone is offered to the app too; its accessory is not in the HomeKit bridge, so the app finds no HomeKit tile for it.

## 1.1.13

- Fixed: the settings page did not start on Windows, nor where the path of the plugin's folder has a space in it, so linking the account with an API key or with e-mail and password failed there. The page's server read its own place as a web address (`/C:/…`, a space written `%20`) and stopped when it found no such file.

## 1.1.12

- Before a command is tried a second time, the device is asked what it does now. A first try whose answer was lost may have been carried out: sending "off" again to a remote with one power button would turn the unit back on.
  - Already as asked: nothing is sent again, and the log says the first try was carried out and only its answer was lost.
  - Not as asked: the second try is sent, as before.
  - Cannot be asked, neither on the home network nor through Sensibo (or Sensibo shows the device offline, so what it shows is the past): nothing is sent again; the command is told as not done and the tile goes back.
- The device itself is asked on the home network; Sensibo is asked when that does not answer.
- Fixed: on a device that HomeKit shows as a heater-cooler (not as a thermostat), the cooling target temperature was neither read from the home network nor written to it; a change of it alone was reported as sent there without being sent.

## 1.1.11

- A command that neither the home network nor Sensibo's cloud carried, for a reason that often passes in seconds (the device off the network for a moment, Sensibo not answering), is tried once more after 20 seconds, the same way. Before, it was given up at once: an "off" or an "on" was lost to a short dropout.
- While it waits, the tile stays as asked. Done at the second try: the usual line in the log, with "at the second try". Not done then either: one warning, and the tile goes back to what the device reports.
- The second try is dropped, and the log says so, when a newer command comes for the same device, when the device reports a change made meanwhile (the remote, Sensibo's app), or when the plugin stops.
- A failure that does not pass by itself (a wrong key, a command Sensibo refuses) is told at once, as before. A command that goes through at the first try is answered exactly as before.
- The daily line in the log counts the commands done at the second try.

## 1.1.10

- A command that neither the home network nor Sensibo's cloud carried: its line in the log now gives both reasons. Before, it gave only the last way tried ("Sensibo did not answer"), and why the home network had not carried it was lost.

## 1.1.9

- A command the device is slow to answer no longer keeps the Home app waiting. The Home app (and a Matter controller) is answered within two seconds; a command still on its way then is taken as accepted and goes on in the background, the same way as before (the home network, then the cloud). Before, the answer waited for the device: one command took 8.2 seconds, Homebridge warned that the plugin was slow, and a little longer would have shown "No Response" for a command that did land.
- Such a command that lands: its usual line in the log gives the real time and adds "the Home app was answered after 2 s".
- Such a command that fails: one line in the log says so, and the tile goes back to what the device reports.
- A command done within two seconds, which is nearly all of them, is answered exactly as before.

## 1.1.8

- An air conditioner that the Home app shows as a fan or a switch (or an Elements as another sensor) is now seen and can be put right. The Home app draws a device by its lowest-numbered part, and a main part made after the others (the look of an air conditioner changed later, a monitor's temperature turned off and on again) has a higher number.
- Seen: once the bridge has numbered the parts. Said once in the log for each device, listed on the settings page under "Refresh the Home app", and in the diagnostics report.
- Put right only when asked: the same button, which then reads "Refresh the Home app and put these right". For the listed devices only, the other parts are made anew after the main one. The text above the button says what stays (the device, its room, its name, automations on the main part, Matter) and what goes (a name typed in the Home app for one of the other parts, automations and scenes that use one).
- Changing "How an air conditioner looks" now asks first and says what follows.
- The main part is kept first in order when the look changes.

## 1.1.7

- Linking on the home network at the start: a first connection that fails is tried again after 2, 4 and 8 seconds (it was 5, 15, 30 and 60), so a device no longer links a minute or more after the others.
- The reason a first link did not open is now in the log, once for each reason.
- The links open one after another, half a second apart, not all at the same moment.

## 1.1.6

- The wait added in 1.1.5 is taken out: with Matter on, the links on the home network open at once at the start again, as before.

## 1.1.5

- With Matter on for the bridge, the links on the home network open 8 seconds after the start, so their first connection is not made while the Matter server is starting. Until then commands go through the cloud where the mode allows it. Without Matter nothing changes.

## 1.1.4

- Matter: the settings page and the README suggest naming the Matter bridge "Sensibo Easy Matter" when adding it, since Homebridge gives it the same name as the HomeKit bridge. The README shows where the Home app gives a code for adding the bridge to a second system.

## 1.1.3

- Matter: before saving a change that adds the device again over Matter (a part shown there ticked or unticked, or its grouping changed), the settings page says that the other app will see a new accessory and that HomeKit is not affected.
- After an outage: a temperature is compared with Sensibo's report in the unit Sensibo reports, exactly. A report of 23.5° no longer counts as the 24° that was asked.

## 1.1.2

- Matter: stopping or restarting the bridge can no longer remove what Matter holds (a clean-up could run a moment after a stop), so rooms and scenes set in the other app stay.
- Matter: an air conditioner that is off shows its fan at 0 as well, so the fan's mode and percentage never disagree.
- The settings page's first line says Apple Home and Matter. The "trial" mark is gone from Local only in Homebridge's own form: it was tried and is offered plainly on the page.
- Inside: one temperature conversion and one setter where there were two, and comments put back next to what they describe.

## 1.1.1

- The plugin's description, shown in the Homebridge plugin search and on npm, and the top of the README now say that Matter is supported next to HomeKit.

## 1.1.0

- Matter, next to HomeKit (Homebridge 2, where Matter is switched on for this plugin's bridge). Chosen for all devices or for each: HomeKit as always, HomeKit and Matter, or Matter alone. The name, the parts ticked and the options are the same either way, there is one state, and a command from Matter follows the same rules as one from HomeKit.
- An air conditioner is a Matter room air conditioner: on and off, Cool, Heat where ticked, Auto where Heat is ticked too, the temperature within the remote's range and step, the room temperature and humidity, the speeds in the Sensibo app's order with Auto, and Dry and Fan only as modes. Its switches, air quality, CO2 and room sensors come with it, and the up-down swing is a switch.
- Elements is one air quality sensor holding all its readings. A Pure is a fan with its air quality, light and Pure Boost, until Homebridge offers Matter's air purifier.
- A device and its parts are one accessory over Matter, as in HomeKit; each part can be its own accessory instead, per device.
- The settings page: a Matter section, a "Shown through" choice in each device's Options with what it is shown through now, and a table of how each part is shown over Matter. The devices list marks what is over Matter.
- The filter's state and the Eve history stay in HomeKit only. With Matter left off, or on a Homebridge without it, nothing changes.

## 1.0.21

- When the internet is down: a command the device takes on the home network while Sensibo cannot confirm it online is now noted as not confirmed also when Sensibo itself cannot be read (an outage of the home's internet), not only when Sensibo shows the device offline.
- Such a change is kept, newest values only, until Sensibo reports it. Once the device is back the log says when Sensibo reports it, or warns with both values if Sensibo still reports something else two minutes later. The Home app keeps showing what the device itself reports, and an old report never steps it back. The diagnostics report lists a change still waiting.
- Speed test: each way is shown on its own, so a way that never gets a command done shows "0 of 7, no successful time" instead of "no results yet". What was not done is counted by reason: refused when sent, not confirmed by Sensibo in time, failed at Sensibo, or left out because another change arrived at the same moment. A command whose turn's way refused it no longer gives a time to the other way.
- Tests for two commands in a row during an outage, a change from the remote while a Home app command travels, and accessories keeping their identity after an upgrade.

## 1.0.20

- Temperature step: a remote that works in Fahrenheit keeps half a degree Celsius, about one degree Fahrenheit, whatever was chosen, and its page says so. A whole degree Celsius there would jump about two degrees Fahrenheit and skip settings the remote has.

## 1.0.19

- Device page: "Temperature step in Apple Home". On a remote that takes half degrees, whole degrees can be chosen instead, so the dial moves a degree at a time; the remote's own half degree stays the default. On a remote that takes whole degrees only, the page says so and offers nothing finer, since the AC cannot set half a degree.
- Device page: "Swing in Apple Home" shows on every AC with swing. Where the remote has two positions only, it says what on and off are instead of offering a choice; the choice of positions shows where the remote has more (Hall General's has Horizontal and Both ways too).

## 1.0.18

- A part that a mode does not have on this remote is not sent at all: some remotes offer no fan speed in Dry, and a slider moved there sent one that Sensibo refused. Now nothing goes, the log says why, and the slider goes back to what is true. Seen in real reports from Fujitsu remotes.
- Refresh the Home app: a second ask within 30 seconds is left out, so presses never pile up changes.
- The toggling-remote check reads the field Sensibo really sends (`remote.toggle`), confirmed from a real report.

## 1.0.17

- Each AC follows its own brand's remote, mode by mode, as Sensibo keeps it:
  - Fan speeds: a mode that offers fewer speeds (Dry often has Low alone, the Fan mode no Auto) gets the nearest speed it has, the log says which, and the slider settles on what really went.
  - Temperature: the dial moves in the remote's own step (half a degree where the remote has it). In a mode that takes no temperature (Auto on some remotes, Fan on all), Apple Home cannot hide the dial, so a move there sends nothing, the dial goes back, and the log says why.
  - Swing: Apple Home has swing on and off only. The device's page now lets you choose which of the remote's positions each means (full range, top, middle, bottom …); by default the widest movement and Stopped.
  - The device's page shows what the remote offers in each mode: temperature range and step, fan speeds and swing positions.
  - A remote that toggles its power with one button is noticed, and the page suggests Sync for it.
- Settings page: the Eve history and the temperature and humidity corrections kept at Sensibo are no longer marked as trials: both were tried on real devices and work. The timer, Sync, Climate React's limits and Pure Boost's sensitivity keep the mark until they are tried.
- Diagnostics: the report shows on the settings page with a Copy button, since a download from inside the page does nothing on an iPhone or iPad; saving it as a file stays for a computer. The report also lists what the remote offers in each mode and how Sensibo describes the remote.
- A part turned off no longer comes back as No Response after a restart. Homebridge shows its saved accessories to Apple Home before the account is read, so a part turned off since was shown again at every start and taken away a moment later, which the Home app could miss. Parts turned off are now taken away before the bridge is shown, and if any was, the Home app is told again a little after the start.
- The Home app is made to read the accessories again: a part removed here could stay in the Home app as No Response when the Home app or the home hub missed the change. The plugin now tells it twice more, 15 seconds after any part is removed, and the settings page has a **Refresh the Home app** button that does the same for every accessory on demand. Each accessory gets a hidden detail and loses it seconds later, so the Home app fetches the list twice and ends on the true one; nothing shows in the Home app, nothing restarts and nothing is lost.
- README: a Troubleshooting section for a part that shows No Response in the Home app although it is turned off here (the Home app's own saved copy), with the steps from the lightest to removing the bridge as the last resort.

## 1.0.16

- Fan sliders follow the Sensibo app's order and move in equal stops, as in the Samsung plugin: Quiet 0 %, Low 25 %, Medium 50 %, High 75 %, Auto 100 %. Dragging jumps from speed to speed, the number shown is the one it will land on, and the numbers in between (15, 16 …) no longer show. Before, 0 % was Auto and the steps were not evenly spaced. Dragging to 0 % still keeps the AC on; the speed Apple Home adds when the AC is switched on from its tile is still ignored, so a switch-on never turns the fan to Auto. A unit with other speeds has them in its own order, Auto last where it has one.
- When Sensibo's cloud stops reaching a device that the home network still reaches, the log says so once, and once again when it is back. Until now the parts that need the cloud (feels-like, fan speed, air quality) turned to No Response in the Home app with nothing in the log to say why; power, mode and temperature kept working on the home network.
- The README says where to report a problem: an issue on GitHub with the Homebridge and Node.js versions and the settings page's diagnostics report.

## 1.0.15

- The plugin's description (Homebridge's plugin page, npm) and the README's opening say what a link gives: an API key or the Sensibo email and password for every device and feature, and a device's HomeKit code on top for faster commands on the home network, or alone for the basics.
- A command taken on the home network while Sensibo's cloud shows the device offline says so in the log: the device accepts it even then, and may carry it out only once it is back online (tried on Air and Air Pro). Before, the line read as done.
- Speed test: every timed command counts. The summary, the settings page and the diagnostics say how many of them Sensibo showed done on each way (for example "1.3 s, 6 of 7 done"), so a way that fails more cannot look faster by its middle value alone. A command that reaches Sensibo at the same moment as another change (the remote, the Sensibo app) is not counted, instead of being timed against someone else's change.
- The README's pictures load from GitHub, so they show on npm too, where the package carries none of them.
- The README says how to move over from another Sensibo plugin one room at a time, what happens to rooms, scenes and automations, and how to go back.

## 1.0.14

- Every part of a device carries its name: a part made by an earlier version had an empty "Configured Name", which apps such as Eve list as blank rows. It now gets the name Apple Home was given for it, so nothing changes in the Home app. A name changed in the Home app is never empty, so it is never touched.

## 1.0.13

- Settings page: "HomeKit code only" is offered again under "Way to connect", for anyone who would rather not link a Sensibo account. Tried in real use, it works: the plugin needs no account, and the device carries out commands through its own internet connection. Its name says what it gives, "basics", in place of "trial", and short enough to fit a phone. Its note says plainly what needs an account (fan speed, swing, air quality, the filter and the rest), and the three steps to link are laid out one under another.
- Settings page: "Local only" is offered again as a mode, the same as before, named "Local only (basics)" in place of "trial". Power, mode and temperature go on the home network; the other parts stay in the Home app and show No Response; the plugin asks nothing of Sensibo's cloud, while each device still needs its own internet connection to carry out commands. So every way tried earlier is back where it was: Through Sensibo's cloud, Local first, Local only; and the API key, the email and password, the HomeKit code.

## 1.0.12

- The air quality word follows Sensibo's own limits, as the Sensibo app shows them, from one table for every device: Elements' score 0–100 is Good, 100–150 Moderate (Fair in Apple Home), above 150 High (Poor). 1.0.9 took 50 as the end of Good, from an old Sensibo help page, and showed Fair where the Sensibo app said Good.
- Without that score, the worst reading decides, each by the Sensibo app's limits: TVOC 500 and 1,500 ppb, PM2.5 25 and 75 µg/m³, CO2 1,000 and 2,000 ppm, ethanol 10 and 20 ppm. Ethanol now counts. "Excellent" is no longer given: Sensibo has no such word.
- The README has a table of these limits, each reading with its ranges and where it shows in Apple Home.
- Settings page: signing in with email and password, and Local first with its home-network link, are no longer marked as trials: both are in daily use and work.
- Settings page: "Local only" and "HomeKit code only, no account" are no longer offered. Tried in real use, a Sensibo carries out a command only once Sensibo's cloud reaches it, and most of its abilities live there, so the ways to connect are the API key or the email and password. A setup already on either keeps working and still sees it.
- Settings page: the button opens Sensibo's website settings (home.sensibo.com/webapp/settings) instead of the key page itself, whose address opens the Sensibo app on an iPhone, and the app has no API key page. The steps say exactly what to do there: sign in with the Sensibo app's email and password, Account, Manage next to API keys, name the key, Add API Key, copy it. The address is shown with a Copy button for Safari's address bar, and a link leads to Sensibo's help page about API keys.
- Settings page: switching between the API key and the email and password works both ways and sticks. Each way, once linked, is kept beside the other in this plugin's own folder; choosing the other one in "Way to connect" switches to it at once, with nothing typed again and no restart, and the bridge uses it within seconds. Before, a password sign-in replaced the key, and choosing "API key" again only showed the form, so the plugin stayed on the password. A kept sign-in that Sensibo no longer accepts is let go, and the page asks for it again. Neither the key nor the token ever reaches the page, the log or the settings file.
- When Sensibo refuses live updates, the log says so once. With an email-and-password sign-in, changes made outside Apple Home (the remote, the Sensibo app) show whenever the Home app asks for the device, which it does while it shows it (each ask reads Sensibo again, at most every 5 seconds), and otherwise within a minute; an API key brings them at once, also to automations.

## 1.0.11

- Settings page: the air conditioner's look reads "Air conditioner" or "Thermostat", so the choice fits a phone's width instead of being cut; what "Air conditioner" means (fan speed and modes on one page) is in the note under it.
- Volatile organic compounds are shown as they are: Apple's own limit stopped a high reading at 1,000 µg/m³.
- The README shows the settings page as it is now, and new pictures from the Home app: an air conditioner's room, inside its tile, the fan strip, and an Elements.

## 1.0.10

Settings page (nothing removed; every option, button and note is where it was):
- Each device shows the room as it reads it: temperature and humidity. An Elements shows its air quality word and its CO2; a Pure its fan speed.
- An air conditioner that runs reads "Cool to 22°", as the Home app says it, so the set temperature is never taken for the room's.
- The list follows the devices while the page is open: read again every 15 seconds and drawn again only when something shown changed, never while something is being typed, chosen or sent.
- With the speed test on, its results so far show under it: home network and cloud, the middle value of each.
- The options of a device are boxes, two or three to a row on a wide screen and one on a phone, each with room for a finger; the ones ticked are marked.

Faster answers:
- Changes made together in the Home app are gathered for 250 ms instead of 350, and the short waits that tell a drag to 0 % from an "off" are 300 ms instead of 400.
- A command to Sensibo's cloud is given up after 8 seconds, before Apple Home's own limit of about 10, so the tile answers instead of showing No Response, and in Local first the home network carries it instead. Reading from Sensibo keeps its 15 seconds.

## 1.0.9

- Elements: the air quality word in Apple Home now follows Elements' own score, the number the Sensibo app shows: 0–50 is Good, 51–100 Fair (Moderate in the Sensibo app), above 100 Poor (Unhealthy). Before, it was worked out from the separate readings and could say Excellent where the Sensibo app said Good.

## 1.0.8

- One notice when a change is saved on the settings page, not two: the blue "Saved. Applying in Apple Home…" no longer appears; the green "Applied in Apple Home" alone says it is done (or a yellow notice if the bridge has not confirmed it).

## 1.0.7

- A fan, swing or light change goes to Sensibo as that one part alone, as Sensibo's own apps do, never as a whole state built from what the tile shows. A whole state could carry an old "off" when Sensibo had meanwhile switched the unit on (a command it had held), and moving the fan switched the air conditioner off.
- When Sensibo's cloud gives no answer, or still holds earlier commands the device has not picked up (TooManyPendingCommands), the device is read again after 5 and 20 seconds, so the tiles show what really happened even when those commands land late.
- In Local first, a command the cloud does not take goes on the home network instead of failing, the speed test's cloud turn included.

## 1.0.6

- Dragging the speed slider inside the air conditioner's tile to 0 % no longer switches it off when Apple Home sends the "off" just before the 0 % (seen on Air and Air Pro): an "off" waits a moment to see whether a 0 % comes with it, and if so it is Auto and the unit stays on.

## 1.0.5

The fan, as in the Samsung plugin (tried on Sensibo Air and Air Pro):
- Medium sits in the middle of the slider and the strongest speed at the top, as people expect: with Quiet, Low, Medium and High that is 17 · 33 · 50 · 100 %. A value between two steps goes to the nearest one, so 30 % is Low instead of jumping to the next step.
- Dragging the slider to 0 % is Auto and no longer switches the air conditioner off (Apple Home sends "off" a moment after a 0 % drag).
- A tap on the tile to switch on keeps the unit's own speed: the 100 % Apple Home sends with it no longer turns the fan to High. Without that speed the switch-on can go over the home network, so it is quicker.
- Manual right after a slider move keeps the speed on the slider instead of the last manual one.
- The fan strip switches the air conditioner on, never off.
- The speed slider inside the tile and the one on the fan strip settle together on the step really chosen, once the finger lets go.
- A command that fails is said once in the log, not once for every part it carried.

## 1.0.4

The log, as in the Samsung plugin:
- Each command says how long it took and which way it went: `[Hall General AC] sent: on, cool, 22° (0.8 s, home network).`
- A line when a device stops answering (Apple Home shows No Response) and one when it answers again, with how long it was away.
- Once a day, one line per device for the last 24 hours: connection losses and the longest gap, home-network link renewals, and the commands answered with their average and slowest time.

## 1.0.3

- As in the Samsung plugin, an air conditioner's humidity and filter (condition, life left, reset) now sit inside its own tile instead of tiles of their own; a Pure's filter sits inside its tile too. They follow the tile's reach, so a slow cloud never turns the whole tile to No Response.

## 1.0.2

- Temperature and humidity in Apple Home now match the Sensibo app. With a device linked on the home network, its own HomeKit readings were shown, and those carry no correction (Sensibo's temperature and humidity calibration). Now Sensibo's corrected figures are shown while the cloud answers; the device's own readings stand in only when the cloud is away, corrected the same way (the temperature correction added, and the humidity worked out again for the corrected temperature, as Sensibo does).

## 1.0.1

- The fan strip has Auto and Manual above the speed slider, as in the Samsung plugin: Auto is the device's own automatic fan, Manual goes back to the last speed chosen by hand.

## 1.0.0

First stable release: everything from the betas below, tried on Sensibo Air, Air Pro, Pure and Elements in all three ways of reaching them.

- Speed test: a command sent on the home network shows at Sensibo as Pending first; the test now waits until Sensibo shows it done, so both ways are timed to the same point. Sensibo's history is read once a second and one command is followed at a time, so Sensibo no longer asks to wait.
- The log names a fan change plainly ("fan low", not "fanLevel low").
- Settings page in the look of the Samsung plugin's page: version, mode and connected-device badges at the top; setup (mode and way to connect) folds away once complete; devices in groups that say how many are connected; each row shows the room temperature, the home-network link and what the device is doing now ("on now · Cool · 22°"), with one button that opens its options. Remove sits inside the options, away from the other buttons, and every button is a comfortable size for a finger.
- The keyword "offline" is gone from the package: Sensibo devices need the internet to carry out commands.

## 0.1.0-beta.17

- Local only keeps every tile: switching mode no longer removes parts from the Home app (which lost their room, name and automations, changed the look of the tiles, and left the Elements as "Not Supported"). A part that needs Sensibo's cloud shows No Response instead.
- While the bridge starts, the settings page no longer marks every device Offline: a device the bridge has not read yet is shown as the account reports it.
- A part removed after a rename is named correctly in the confirmation.
- The confirmation stays short: Eve's history store is no tile and is left out, and a change to many devices at once (a change of mode) gives the count, with the details in the log.

## 0.1.0-beta.16

- Speed test (Local first): commands take turns between the home network and the cloud, and each one is timed until Sensibo records it. The log and the diagnostics report give the middle value of each way.
- Saved changes are confirmed as in the Samsung plugin: the settings page waits for the bridge and says what reached Apple Home (name, parts added or removed), or says plainly that it was not confirmed. The log says the same per device.
- A new name reaches the Home app after a restart too: the accessory takes the new name, and each tile's new name is announced again while the home hubs reconnect.

## 0.1.0-beta.15

- The local link is described in a few words wherever it is chosen: optional, speeds up commands, internet still required (Sensibo Air and Air Pro carry out commands only while online, with this plugin or the Home app directly).
- A part that cannot be reached says so once every 30 seconds, not once per step of a dragged slider.

## 0.1.0-beta.14

- Honest wording about the internet. In tests with their internet cut, a Sensibo Air and an Air Pro each accepted every command on the home network but did not send it to the air conditioner. The settings page and the GitHub page no longer say that local control keeps working without the internet: the local link is faster and keeps commands off Sensibo's cloud, but the Sensibo device itself still needs the internet.
- Every log line about a command says what was asked, including commands that went through the cloud or were not done.

## 0.1.0-beta.13

- Each command leaves one short line in the log: what was asked and which way it went ("on, cool, 24° — sent on the home network").
- A press that cannot be sent says why in the log, instead of only showing No Response.
- A link on the home network that drops and comes back within 30 seconds no longer fills the log; a drop that lasts is said once, and so is its return. Diagnostics count the drops.

## 0.1.0-beta.12

- **Link by HomeKit code alone, no account** (trial): under How to connect, search your network, pick a Sensibo Air, Air Pro or Pure, type its HomeKit code (or read it from a photo of the QR code), name it, and press Link and add. The device is read from itself over HomeKit and works with no Sensibo account and no internet: power, cooling or heating mode, target and room temperature. Removing its local link removes the device.
- The pairing steps are explained on the settings page and on the GitHub page: restart the Sensibo to put it in pairing mode, take the Accessory name and the Setup code from the Sensibo app (the device, its settings, then Apple HomeKit), then search and link soon after.
- In Local only, Heat and Auto follow your ticks instead of being hidden.
- Local first: a session on the home network that looks open but has gone quiet is replaced by a fresh one, and the command is tried there once more before the cloud.
- Local first: when a command cannot go on the home network, the log says why and that it went through Sensibo's cloud. When Sensibo also shows the device as offline, the command is refused (the tile goes back) instead of being handed to a cloud that cannot reach the device.
- Diagnostics show the way each device's last command went (home network or cloud).
- New screenshots on the GitHub page.

## 0.1.0-beta.11

- The new names now reach devices added earlier: a saved name that is only the room's name was the old default, so the device takes its new name ("Living Door AC") and every part inside follows ("Living Door AC Fan"). A name you typed yourself stays.
- "How to connect" is folded once the account is linked, and offers the ways to connect: API key (the official way), or email and password (trial; the password is used once and kept nowhere, only the sign-in token is kept). Linking by HomeKit code alone, without an account, is listed as coming.
- Each device shows whether it is linked on the home network, supports a local link, or is cloud only.
- A reading that arrives while a command is on its way no longer confirms that command: if Sensibo refuses it, the tile goes back to the truth.
- Unlinking the account stops everything at once: the live stream, the cloud client and the key in memory.

## 0.1.0-beta.10

- Devices are named as the Sensibo app names them: the room's name followed by what the device is ("Living Door AC", "Bed Pure", "Bed Elements"). A name set in the device's Options still wins.

## 0.1.0-beta.9

- A button opens Sensibo's API key page, before linking and after it.
- "Filter cleaned": an optional press switch per device that tells Sensibo the filter was cleaned, so the count starts again (the Home app shows the filter's condition and life but offers no reset).

## 0.1.0-beta.8

- Heat is an option, not part of the base: the tile offers Heat only on the air conditioners where it is ticked under "Shown in HomeKit". Cool is always offered; Auto stays on until unticked.

## 0.1.0-beta.7

- Heat and Auto are ticks of their own under each air conditioner's "Shown in HomeKit": untick one and the tile's mode list no longer offers it.
- The guidance for a device that is not found says that its readiness for linking closes a while after it restarts.

## 0.1.0-beta.6

- The network search lasts longer and asks again every two seconds, since small devices often miss a single question.
- When a device is not found, the page names what it looked for (the device's "Accessory name", as the Sensibo app shows it) and says what to check, including restarting the Sensibo device, which is when it announces itself for linking.

## 0.1.0-beta.5

- History for the Eve app: tick "Temperature and humidity history" on a device and Eve draws both over time (with CO2 where the device measures it). A trial part, off until ticked.
- Settings kept at Sensibo, from the device's Options: temperature and humidity correction, Climate React's low and high limits, and Pure Boost's sensitivity. Only what changed is sent, and the page says what Sensibo accepted. A trial.
- The timer now uses the address Sensibo documents for it.
- Searching the network for a local link asks on every network interface of the Homebridge machine (Docker and multi-interface setups could miss the home network), and no longer lists Homebridge's own bridges as if they were devices.
- Each device seen on the network is matched to its own Sensibo device by its hardware address, so a device's Options offer only that device, and linking one device's HomeKit side to another is refused.
- The light is changed on its own, the way Sensibo's apps change it, so a Pure's light can be switched while the Pure is off and stays as set.
- A command Sensibo accepted but the device did not take is treated as refused: the tile goes back to the truth and the log says why.
- The setup code can be read from a photo of the HomeKit QR code, taken from the settings page.

## 0.1.0-beta.4

- Live updates: the plugin listens to Sensibo's event stream, so a change made on the remote or in the Sensibo app shows within seconds. Everything is read again only every 15 minutes while the stream is open, and every minute if it drops.
- The API key travels in a header, never in an address, and a wait asked for by Sensibo is respected.
- Thermostat look: choosing a mode switches the air conditioner on, including the mode it was last in.
- Commands sent one after the other no longer overtake each other, and the newest one decides what is shown.
- A refused command no longer leaves the tile showing a state the device is not in.
- Local first: when the cloud is down, values that only the cloud knows (fan, swing, CO2, air quality, filter) show "No Response" instead of an old figure, while power, mode and temperature keep working.
- Removing a local link from a device that does not answer keeps the link; a second, explicit press forgets it.
- Sensibo Pure: the light is a bulb on the purifier's tile, with a dim step, and stays as it is when the fan is off.
- The filter's condition and life are listed inside the main tile.
- Diagnostics list what a linked device offers over HomeKit.

## 0.1.0-beta.3

- The three ways to reach devices now all work: through Sensibo's cloud, local first with the cloud as a fallback, and local only. The two local ways are a trial.
- Local link for Sensibo Air, Air Pro and Pure: under a device's Options, search the network, pick the device and type its HomeKit setup code. Power, cooling or heating mode and temperature then go straight to the device and keep working when the internet is down.
- The local link is written in plain JavaScript inside the plugin; nothing is compiled on the Homebridge machine.
- A device whose address changes is found again on the network.
- Removing the local link frees the device, so it can be linked elsewhere.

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
