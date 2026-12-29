# Changelog

What changed for people using BoothSync, newest first. The same notes are on each [GitHub release](https://github.com/Aaron-Wickham/boothsync-releases/releases) and in the app under Help › What's New.

## 1.0.31 (2026-12-28)

**Fixed**

- Deleting a song keeps the name of the song that stays. The deleted song's name could take its place.
- The Rename / Split here / Delete song bar stays on the timeline. Near either end it covered the row names or ran off the edge. So does the readout while you drag a drop, a section or a song's start.
- Video settings on Clips shows a picture when your first clip needs a re-cut. If nothing can be drawn until a re-cut, it says so.

## 1.0.30 (2026-12-28)

**Fixed**

- The panel that opens when you pick a song, section, drop or cut has a Close button, and Esc closes a picked song's panel again.
- A long song name no longer pushes the panel's ⋯ button onto a second line.
- On Export and Color, the Rename / Split here / Delete song bar no longer covers the timeline. The same actions are in the song's panel.
- Color shows its name in the list of steps on Projects.

## 1.0.29 (2026-12-28)

- Small fixes and improvements behind the scenes.

## 1.0.27 (2026-12-28)

**New**

- Save in HDR. In All settings, pick HEVC or ProRes and turn on HDR: stage lights filmed in log or HDR come out brighter on an HDR screen. The preview shows the normal picture.
- Color areas can follow the DJ. In Color › Areas, turn on Follow the DJ and the oval or rectangle moves with them, on every camera.

**Better**

- Updates are smaller. BoothSync downloads its engine once (about 335 MB) the first time you open this version. After that, most updates are about 120 MB instead of 420.
- Undo covers adding and removing cameras, files and room sound on Import. Removing one no longer asks first: it says what it removed, with Undo beside it.
- Following the DJ holds on through deep bends and fast moves that used to lose them, and finds them sooner when they walk in. A vertical clip that follows the DJ may say it changed since you saved it.

**Fixed**

- AV1 videos open on M1 and M2 Macs.

## 1.0.26 (2026-12-28)

**Better**

- Saving a graded 4K video takes about half the time. A 43-minute set now takes about 20 minutes on an M5 Mac. The color is now drawn by your Mac's graphics chip, and the sound is made at the same time as the picture.
- The crowd sound is made once and kept, so saving the same set again starts sooner.
- Cancel works right away, also while BoothSync is getting a save ready.
- Undo covers more of Export: the file's name and folder, a clip's video settings, and the framing you set in Check framing.
- What's New shows every change. The last update's list left some out: presets for YouTube, Facebook, X and Vimeo, All settings, your own presets, and Test 10 seconds.

**Fixed**

- Quitting while a video was being saved could mark it as failed. It now waits in the queue for Continue.
- A file that appeared in the folder with the same name during a save was replaced without asking. The new video now gets its own name.
- If another app is using your Mac's video encoder, BoothSync waits a moment and tries again before it gives up.
- BoothSync checks for enough free space for the sound too, and says so when the disk is full.
- Two quick changes in the export settings could undo each other. Both are now kept.
- Pressing Esc while typing a number, naming a preset or dragging a watermark closed the whole window. It now only cancels what you were doing.

## 1.0.24 (2026-12-28)

**New**

- Presets for where your video is going: YouTube in 4K, 1440p and 1080p, Facebook, X, Vimeo, ProRes, or a small copy for a client. Clips have Shorts, Reels and TikTok.
- All settings shows every export setting beside a real frame of your video: format, size, frame rate, bitrate or file size, sound and more. Save your own presets, and test 10 seconds before you save the whole set.
- Add a watermark to your videos and clips. Drag it on the picture, drag a corner to size it, or type its size, place and opacity.
- Add to queue: line up videos from any project and keep editing while BoothSync saves them one after another. If you quit, the rest are still there next time, waiting for Continue.
- Save your full set as 9:16, 4:5 or 1:1. The cuts stay the same, and each camera can follow the DJ. Clips can be 4:5 and 1:1 too.
- Check framing shows what will be seen from each camera in every song before you save. Fit keeps the whole picture, with black around it.

**Better**

- Saved videos keep an even quality from start to finish, and come out closer to the size BoothSync says. If one comes out bigger than planned, BoothSync tells you.
- Your Mac stays awake while videos are being saved.

**Fixed**

- If a camera's drive came unplugged while a video was being saved, the picture could freeze and the video still said it was done. The save now stops and says which file is missing.

## 1.0.17 (2026-12-27)

**New**

- Auto grade: one press in Color makes one camera look good and matches the others to it. The settings it makes are ordinary ones you can change, and Remove takes it off.

**Better**

- BoothSync uses American spelling everywhere.

## 1.0.14 (2026-12-27)

**New**

- Color step: grade the whole set, one camera, a section or a single cut, with light controls, color wheels, curves and single colors.
- Areas in Color give one part of the picture its own light, with an oval, a rectangle or a gradient. Drag it right on the video.
- Curves by color change the shade, strength or brightness of any color by drawing. A cut's color can also change from its start to its end.
- Detail tools: sharpen, less noise, grain, fade and vignette.
- Waveform, RGB and vector scopes, a split before and after, and a warning on clipped areas.
- Use your own LUTs as a look, save your grade as a LUT, or save it as a preset for any project.
- Footage plays as soon as it's imported. You can go on to Sync, Drops and Cuts while the previews are still being made.
- On Cuts, each camera's row shows where your video uses that camera. Point at a cut in another camera's row and press Use to switch to it.
- Save your video as ProRes, for more editing without losing quality.
- Your grade goes with you to Premiere, Resolve and Final Cut: a color file for each color your clips have, or Graded clips with the color already done.
- Log footage from Nikon, Fujifilm, Blackmagic, Leica, Samsung, ARRI and RED cameras, newer iPhones and older Canons can be turned into normal color.
- MXF files from Sony and Canon cameras, and AV1 video on Macs that can play it.
- Color files can be .cube, .3dl, .csp, .clf, .look or a Hald picture.

**Better**

- Projects open much faster, the music row shows almost at once, and moving along the timeline no longer waits for it.
- Changing how a camera was filmed (GP-Log, GP-Log2, S-Log3 and the rest) shows at once, without making the preview again.
- Match color gets cameras closer to each other, and works on cameras that have no preview yet. Projects that already use it keep their look until you turn it on again, but a set with a camera that has no preview can look a little different.
- DJI cameras filmed in D-Log M are recognized, and one press adds their color and matches your cameras.
- If a camera's files don't say how they were filmed, BoothSync asks. You can also say that footage is graded already, and it leaves the color alone.
- HEVC videos are now 10-bit, so dark walls and fades look smoother.
- A long DJI recording that the camera split into several files is added as one.
- The other steps show a camera row only when something is wrong, so the music gets more room.
- BoothSync checks there is room on the disk before it starts a save.
- BoothSync now says "color" everywhere.

**Fixed**

- HDR and wide-color footage looks the same in the app as in your saved video. Older HDR previews are made again by themselves.
- Project pictures, posters and held frames have the same colors as the video. The Sync screen and clip previews show your color match and look.
- Video from older camcorders shows in its right shape, without comb lines on movement.
- Files BoothSync can't use (360, RAW) are named, with what to do. A video that was cut off is found when you add it, not when you export.

## 1.0.3 (2026-12-27)

- Progress bars and time left are now based on how long each step really takes, including saving the sound, music analysis and sync.
- The Jobs list shows how long each job has left, and the total when more than one is running.
- When something can't load or save, BoothSync says what it was, right where it happened, with Try again.
- If a screen ever stops working, you get a clear message with Reload and Back to projects.

## 1.0.2 (2026-12-27)

- Add track files now finds tracks it used to miss, and names any that aren't in your set.
- Drops are found more accurately when you add your track files. Add them again to update a set.
- The top bar has more space above and below its buttons.
- A camera's Details on the Import screen are easier to read.

## 1.0.1 (2026-12-25)

- The update prompt's summary no longer stops mid-word.
- The BoothSync website has a new design, new pictures of the app and a working drop video.
- The undo shortcut's description in the shortcuts list now says what it covers.

## 1.0.0 (2026-12-25)

**New**

- BoothSync has a new look and layout. Every edit step keeps the picture, the transport and the timeline in the same place, with one side panel you can drag to the left or right.
- Your first cut makes itself. Pick a Look (Smooth, Club, Hype or DJ focus) and you're done, or fine-tune it and save your own.
- Export now leads with Save as MP4. Premiere and Resolve / Final Cut are still there, with more options: name and folder, frame rate, poster frame, YouTube description and MP3.
- Clips have their own page. A clip is made for every drop, best first, and Follow the DJ keeps the DJ in a vertical frame far more reliably.
- Room sound from a separate recorder (such as a Zoom H5) can be added on Import and mixed in.
- Timeline rows resize and fold, zoom has fit buttons, and song sections sit on phrase lines.
- Motion has more presets and full manual control.

**Better**

- Cameras line up more tightly with the music, including short clips.
- Projects you synced before this update line their cameras up more closely by themselves when you open them. Your cuts don't change.
- Loose camera files can be dropped on Import, and files from two identical cameras stay two cameras. If one lands on the wrong camera, Details has a Move to button.
- Undo is faster and covers more settings.
- GoPro log and DJI D-Log M footage now come out much closer to GoPro's and DJI's own colors, and club lighting keeps its detail.

**Fixed**

- 25 fps Premiere exports came in stretched wide.
- Some markers went missing in Premiere.
- MP4 picture could run slightly ahead of the sound.

## 0.1.x

Everything before 1.0.0 is on the [GitHub releases page](https://github.com/Aaron-Wickham/boothsync-releases/releases).
