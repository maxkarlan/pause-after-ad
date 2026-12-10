# Pause After Ad

A Chrome extension (Manifest V3) for opening videos in background tabs. Open a video link in a background tab and by the time you get to it, any YouTube ads have played out (or been skipped) and the video is paused at the start.

## Install

1. Clone or download this repository somewhere permanent.
2. Open `chrome://extensions` in Chrome and turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick the `extension` folder.

## What triggers it

Auto mode (on by default) covers Chrome's usual ways of opening a link in a background tab:

- Right-click > "Open link in new tab"
- Cmd-click (Ctrl-click on Windows/Linux)
- Middle-click

There's also a right-click item, "Open link in new tab + pause video", that works even when auto mode is off.

Left alone on purpose: tabs you open in the foreground, Cmd+T, bookmarks and typed URLs. Only the first video page in the new tab is paused; later navigation in that tab plays normally.

## How it works

- The background script marks a tab when a page opens a link into it in the background. The content script in that tab asks whether it was marked, then waits for the video.
- On YouTube it waits for any ad to end, clicking Skip when it appears, then pauses the real video. On other sites it pauses the first HTML5 video once it starts playing.
- Chrome won't start loading media in a tab you've never looked at, so a background video would just spin. When the extension sees a stuck video, it shows that tab for a few hundredths of a second and switches straight back. You'll see a brief flicker a second or two after opening the link.

Click the toolbar icon to turn auto mode off (the badge shows "OFF") or back on.

## License

MIT
