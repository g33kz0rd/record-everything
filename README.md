# Record Everything

Windows desktop app that records the microphone and whatever is playing through the speakers, then writes an MP3 beside the WebM when the recording finishes.

The window can sit in the system tray. Closing it does not quit. Recording continues until you stop it or choose Quit from the tray icon.

## Download

The current Windows build is attached to the [GitHub releases](https://github.com/g33kz0rd/record-everything/releases). Download `Record-Everything-<version>-win-x64.exe` and run it. There is no separate installer.

When a newer release is published, the app offers to download it and replace this copy. Stop the recording first. The download comes from this repository's GitHub releases, and the app checks the file's SHA-256 before it replaces itself.

Windows SmartScreen may say the publisher is unknown, because the executable is not code-signed. Choose More info, then Run anyway, if you trust this build.

## Recording

- Press the round button, choose Start recording from the tray, or press `Ctrl+Alt+R`.
- The app mixes the default microphone with Windows speaker loopback (what you hear) into one WebM/Opus file.
- Meters show whether each source is actually receiving sound. If speakers stay silent, set a default playback device and turn off audio enhancements for that device.
- If one source cannot be opened, the recording continues with the other and the window says which one failed.
- Files are written to the folder shown under Recordings. The default is `Documents\Record Everything`. Change it in Settings. Each recording is a `.webm` file plus a `.json` file. When the recording stops, the app writes a matching `.mp3` beside it.
- Stop the current recording before changing the folder. Older files stay where they were.
- The recordings list scrolls on its own. The play bar sits under that list.

## Build

The build script refreshes icons, runs the logic tests, smoke-tests the window, and produces a new portable exe. Run it after every change:

```bash
./scripts/build.sh
```

On Windows:

```powershell
.\scripts\build.ps1
```

The executable is written to `dist/Record-Everything-<version>-win-x64.exe`. Building the Windows exe from Linux does not require Wine. The window and tray icons are applied by the app itself.

For local development without packaging:

```bash
npm install
npm start
```
