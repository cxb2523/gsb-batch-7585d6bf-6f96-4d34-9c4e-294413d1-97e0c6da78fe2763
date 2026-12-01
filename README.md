## try it on the web here - https://pulsrviz.app/ or download a standalone version in [releases](https://github.com/1337raspberry/pulsrweb/releases)

### its just a silly lil visualiser but it looks very cool imo. 
### i'm autistic as shit and i like when music syncs up with visuals. do whatever you want with this

#### below is the readme proper featuring a bunch of slop prose from the robot. I'll rewrite it all properly at some point so it doesn't sound so dreadful

# README:

pulsr turns the sound playing on your computer into a ridge of lines that moves with the music, drawn in 3D in the browser. Play something in another tab, share that tab with the page, and watch it. Sharing a tab's sound needs Chrome or Edge on a computer. Every browser can play your own music files (pick them, or drop files or a folder on the page; they never leave your computer) or listen through a sound input, which in Firefox on Linux can be the "Monitor of …" input that carries everything the computer plays.

Nothing leaves your computer: the sound is analysed in the page, and there is no server, account or analytics.

## Keeping looks

Press P for the options. Everything here is in two of their folders (bank, random + auto) and on keys.

**The bank.** Looks you want to keep go in numbered slots, remembered by the browser (or the app) on that device. Shift with a number key keeps the current look in that slot, and the number key alone puts it back on; `0` is slot ten, and the left and right arrows (or `[` and `]`) go back and forward through the slots. Up and down do the same through the presets. With your own files playing, shift with left or right moves through the file. The options name, replace and empty slots, and export the whole bank as a file that another pulsr can import.

**Random and auto.** R puts on a random look. The options can tell it to keep the colours, shape, line, tint, backdrop or filters as they are. A turns auto on and off: the look then changes by itself every so many seconds or beats, either to a random one or to the bank's next slot.

**Tap tempo.** Whatever moves on the beat follows the kick drums pulsr hears, which suits music that has them. For music that does not, or a beat it keeps missing, tap M in time. Each tap is a beat, and from the second tap the beats carry on by themselves at the pace of your taps, measured over up to the last eight, in place of the ones heard. A single tap later on moves the beats onto that tap at the same pace, and a new run of taps sets a new one. Taps more than two seconds apart count as separate runs, so the slowest tempo is 30 beats a minute and the fastest 240. Shift+M hands the beat back to the music. Auto counts tapped beats too when it is counting in beats. A controller's pad or an OSC message can tap as well.

**Putting a slider back.** Right click a slider's name to put it back as the look had it: as the preset, the slot, the random look or the link that brought the look up left it.

## Playing it live

This part is about the desktop app, which is the one to play a show from. Its controls are in the options' control folder.

**Sound in.** Besides everything the computer plays, the app can listen to a microphone or to the line in from a mixer or sound card: "listen to mic / line in" when it starts, and I picks which input.

**Performance mode.** Shift+F fills the screen and keeps everything else off the picture: no status line, no options, no notices, no pointer, and the screen stays awake. Keys, controllers and messages still work, and any of them can turn the mode on and off. Esc leaves. X fades to black and back, and Z freezes the picture.

**MIDI.** "connect midi" listens to a controller. Pads on notes 36 to 51 and program changes put on the bank's slots. Anything else is tied by hand: pick what to tie, press learn, and move the control. A knob or fader moves a slider through its range or a list through its choices; a pad or button presses.

**OSC.** "osc in" listens for OSC messages on a port of your choosing (9000 unless changed).

- **Where to send.** To the address this computer has on the network, and that port. "control list" shows both once OSC is on. The sender has to be on the same network.
- **The firewall.** The first time OSC is switched on, the computer's firewall may ask whether pulsr may accept incoming connections. Allow it: until then, only senders on the same computer get through. A firewall that does not ask may need pulsr, or the UDP port, allowed in its settings.
- **What to send.** A button that sends 1 going down and 0 coming up works as it is. Numbers can be whole or decimal, and names are sent as text.

**The control list.** "control list" opens every key, what a controller does, every OSC address and every setting a message can name, in a sheet beside the options. "print" on the sheet puts it on paper, and each release comes with the list for that version as a PDF. The same list is here:

<details>
<summary>The control list</summary>

**Keys**

| key | does |
| --- | --- |
| `1 to 9, 0` | the bank’s slots one to ten |
| `shift + 1 to 9, 0` | keeps the look in that slot |
| `left, right` | the bank’s previous and next slot (also [ and ]) |
| `up, down` | the previous and next preset |
| `R` | a random look; with shift, back one |
| `A` | auto on and off |
| `T` | the next palette |
| `G` | the next colours |
| `V` | the camera back to the front |
| `X` | blackout |
| `Z` | freeze |
| `M` | tap the tempo; with shift, back to the beat in the music |
| `F` | full screen |
| `shift + F` | performance mode; esc leaves |
| `P` | the options |
| `Q` | pause on silence |
| `S` | start or stop listening |
| `I` | choose the sound input |
| `O` | open music files |
| `B, N` | the previous and next file |
| `shift + left, right` | back and forward ten seconds in a file |
| `D` | diagnostics |

**MIDI**, before anything is tied

| from the controller | does |
| --- | --- |
| notes 36 to 51 | the bank’s slots 1 to 16, on any channel |
| program change 0 to 15 | the bank’s slots 1 to 16 |
| any other pad, key or button | whatever it is tied to with learn: an action, a slot, or a switch or list to step through |
| any knob or fader | the slider or list it is tied to with learn, moved through its whole range |

Learn ties a pad, a key or a button to any of: random look, back one look, next palette, next colours, next preset, previous preset, next slot, previous slot, reset view, blackout, freeze, auto on/off, performance mode, tap tempo, beat from the music; to a slot; or to any setting. It ties a knob or a fader to any slider or list.

**OSC**

| address | does |
| --- | --- |
| `/pulsr/roll` | a random look |
| `/pulsr/back` | back one look |
| `/pulsr/slot <n>` | the bank’s slot n |
| `/pulsr/slot/<n>` | the same, for a button that cannot send a number of its own |
| `/pulsr/slot/next` | the bank’s next slot |
| `/pulsr/slot/previous` | the bank’s previous slot |
| `/pulsr/save <n>` | keeps the look in slot n |
| `/pulsr/preset <name>` | a preset by name |
| `/pulsr/preset/next` | the next preset |
| `/pulsr/preset/previous` | the previous preset |
| `/pulsr/palette [<name>]` | a palette by name, or the next one |
| `/pulsr/colours [<name>]` | the palette’s colours by name, or the next |
| `/pulsr/view/reset` | the camera back to the front |
| `/pulsr/blackout [0 or 1]` | off or on; with nothing, the other of the two |
| `/pulsr/freeze [0 or 1]` | the same, for freeze |
| `/pulsr/auto [0 or 1]` | the same, for auto |
| `/pulsr/performance [0 or 1]` | the same, for performance mode |
| `/pulsr/tap` | a tap of the tempo: from the second, beats keep the taps’ pace |
| `/pulsr/tap/off` | back to the beat in the music |
| `/pulsr/set/<setting> <value>` | a setting to a value of its own, as listed below |
| `/pulsr/knob/<setting> <0 to 1>` | a setting to a point along its range or its list |
| `/pulsr/look <text>` | a whole look, as “copy look” writes it |

A button that sends 1 going down and 0 coming up works as it is: the 0 is ignored where an address only does something.

Numbers can be whole or decimal. Names are sent as text.

**Settings**, for `/pulsr/set` and `/pulsr/knob`

| setting | in the options | takes |
| --- | --- | --- |
| `preset` | visual preset | 4am, blip, borealis, bside, closeup, diorama, division, funnies, immersive, lido, lightspeed, llama, magma, nightcall, openlate, p100, plasmaball, redpill, slinky, snowday, sumi, ttyl, vlookup |
| `palette` | palette | ayu, catppuccin, dracula, everforest, gotham, greyscale, gruvbox, kanagawa, nord, one-dark, rose-pine, solarized, tokyo-night |
| `colours` | colours | a name from the colours list of the palette that is on |
| `shape` | shape | barrel, bounce, canyon, drum, flat, galaxy, hallway, joyride, marble, meander, mobius, plumbing, puddle, radar, rollup, sandwich, smallworld, totem, twirl, vinyl, wormhole |
| `line` | line | area, bricks, chrome, clay, dashed, dots, drip, fairy, flames, glass, grid, neon, nib, papercut, ribbon, scope, sketch, skyline, solid, sparks, veils, yarn, zap |
| `tint` | tint | none, borealis, chameleon, crest, embers, flashbulb, glitter, haze, oilslick, onetwo, p7, prism, recede, redline, relief, series, sonar, swell, teletext, thermal, tidelines, wake |
| `backdrop` | backdrop | aurora, cinders, cityglow, deepend, dusk, eclipse, flurry, glyphfall, maze, nebula, pane, pipes, plain, retrosun, ricochet, smokies, spreadsheet, stargazer, storm, studio |
| `filter` | filter | none, arcade, bleed, blueprint, bodycam, bonfire, braille, cctv, cracked, echo, fluted, foil, fpv, fringe, glowup, haze, holo, kaleido, ledwall, mirage, mirror, mosh, nightsight, onebit, plotarea, pocket, pressrun, ripple, scope, solarise, spot, stacker, super8, teletext, telly, thermal, tiltshift, tracking, tty, tubes, typewriter, vector, vfd, vhs, vignette, vortex, windowpane, xerox |
| `filter2` | second filter | none, arcade, bleed, blueprint, bodycam, bonfire, braille, cctv, cracked, echo, fluted, foil, fpv, fringe, glowup, haze, holo, kaleido, ledwall, mirage, mirror, mosh, nightsight, onebit, plotarea, pocket, pressrun, ripple, scope, solarise, spot, stacker, super8, teletext, telly, thermal, tiltshift, tracking, tty, tubes, typewriter, vector, vfd, vhs, vignette, vortex, windowpane, xerox |
| `peak` | height | 0.05 to 1.5 |
| `speed` | speed | 2 to 80 |
| `rows` | depth | 10 to 120 |
| `gamma` | gamma | 1 to 8 |
| `floorCut` | floorCut | 0 to 0.9 |
| `gain` | gain | 0.5 to 3 |
| `attack` | attack | 0.05 to 1 |
| `decay` | decay | 0.05 to 1 |
| `rising` | rising | 0 or 1 |
| `flow` | flow | away, towards live |
| `pause` | pause on silence | 0 or 1 |
| `sync` | file sound sync | -300 to 300 |
| `lineWidth` | line width | 0.5 to 6 |
| `spread` | spread | 0 to 4 |
| `smooth` | smooth | 0 to 0.6 |
| `grain` | grain | 0 to 0.3 |
| `noise` | noise | 0 to 0.1 |
| `span` | span | 0.2 to 1 |
| `edgeTaper` | edgeTaper | 0 to 0.5 |
| `axisCurve` | axisCurve | 0.4 to 1.2 |
| `trench` | trench | 0 to 0.6 |
| `spacing` | spacing | 0.05 to 0.6 |
| `depthScale` | depthScale | 0.2 to 1.5 |
| `fadeCurve` | fadeCurve | 0 to 3 |
| `alpha` | alpha | 0.1 to 1 |
| `fov` | fov | 15 to 75 |
| `tilt` | tilt | 2 to 75 |
| `drift` | drift | 0 or 1 |

</details>

## Run it locally

```
npm install
npm run dev
```

Then open http://localhost:8137/

## Desktop app

The same page also runs as a desktop app for macOS, Windows and Linux, built with Electron. There it can listen to everything the computer plays without anything being shared: start it, click "listen to this computer", and play music in any app. On a Mac this needs macOS 14.2 or later, and macOS asks once whether pulsr may hear the computer's sound.

```
npm run desktop        # build the page and open it in the app
npm run desktop:dev    # open the app on the dev server (run `npm run dev` first)
npm run desktop:pack   # build an installer for this system into release/
```

The Mac app is signed ad hoc, so macOS refuses it the first time it is opened: allow it under System Settings, Privacy & Security, "Open Anyway". Windows shows a similar warning, with "More info" and then "Run anyway". On Linux the app comes as a `.deb` for Debian, Ubuntu and their relatives and an `.rpm` for Fedora, openSUSE and theirs (building the `.rpm` needs `rpmbuild`). Its command there is `pulsrgui`, since plain `pulsr` is the terminal program.

Pushing a version tag (`v` and the version in `package.json`) has GitHub build the installers for all three systems and attach them to a draft release.

## Tests

```
npm test
```

## See also

[pulsr](https://github.com/1337raspberry/pulsr), the original terminal program.

## Licence

MIT
