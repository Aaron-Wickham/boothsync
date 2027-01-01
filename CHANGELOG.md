# Changelog

What changed for people using BoothSync, newest first. The same notes are on each [GitHub release](https://github.com/Aaron-Wickham/boothsync-releases/releases) and in the app under Help › What's New.

## 1.0.96 (2027-01-01)

- The website shows how a whole night with several sets works, with pictures.

## 1.0.94 (2027-01-01)

**New: a whole night with several sets**

- Choose New event and drop in the whole night. BoothSync lines everything up once, you mark where each set starts and ends, and each set gets its own project.
- Two sets can share the minutes where one DJ mixes into the next. Each set keeps only the cameras that filmed it.
- Finish one set, then use its color, cuts, motion, sound, export and camera settings on the others in one go. Cuts a set already has stay where they are, and one Undo takes the settings off every set.
- On Projects, an event is one card with its sets inside it.
- New set and New event are separate buttons, so you can see at the start that you can do either.

**Recordings in several files**

- A mixer recording that your recorder split into several files is joined into one, even when each part is in its own folder, as on a Zoom H5studio.

## 1.0.91 (2026-12-31)

**New: 360 cameras**

- Add the .insv files from an Insta360 straight from the card, or any 360 video as an MP4. BoothSync puts both lenses together itself. This hasn't been checked with a real camera's files yet, so try a short recording first.
- One 360 camera can give you up to eight angles. Each one cuts, colors and exports like a camera of its own.
- Drag the picture to point an angle wherever you want. It can hold still, follow the DJ, or move from one view to another over a cut.
- Aim a single cut or a clip its own way, while the others stay as they are.
- Clips from a 360 camera are made in the clip's own shape, so upright clips stay sharp.
- Premiere, Final Cut and Resolve get each 360 angle as a normal flat video.

## 1.0.88 (2026-12-30)

- After saving a video, BoothSync checks that every frame of your edit is in it, and tells you if any are missing.
- Fixed: when your cuts don't load, BoothSync says so once, with one Try again.
- The website has a privacy page and terms, linked at the bottom of the page.

## 1.0.85 (2026-12-30)

- Fixed: when re-cutting a clip fails, BoothSync says so once, and Try again always re-cuts the clip.
- On a phone, the website shows the app's pictures whole, inside the page.

## 1.0.84 (2026-12-30)

- Auto grade now corrects a camera that films a white wall too warm, so its picture is closer to the others when the room lights are on.
- Match color gets closer when one camera shows a white wall as cream. Projects you already matched stay as they are until you turn Match color on again.
- The website shows more of the app straight away, is shorter to read, and works better on a phone. On a phone, one button sends the page to your Mac.
- Fixed: if re-cutting fails while the To check list is open, BoothSync now says so on the Cuts row, with Try again.

## 1.0.79 (2026-12-30)

**New**

- Export is now the last step, after Clips, and has a page of its own. Tick the full video, the clips you want, or both, then save them all with one button.
- Before you save, Export shows how much space everything will take, about how long it will take, and how much space is free. While videos are saving it shows how each one is getting on, and lets you try a failed one again.
- All your clips share one set of export settings: shape, preset, length, watermark, sound and file names.
- Everything BoothSync isn't sure about is in one list. A yellow flag at the top shows how many things to check, and flags on the timeline show where they are. Press one to fix it there, or say "It's fine".
- Snap: drag along the timeline and it lands on drops, song starts, bars and beats. Turn it on or off with the Snap button or the G key.

**Better**

- Dragging along the timeline shows many more pictures, and close up it is smooth. Playback no longer skips frames.
- The space bar plays and pauses wherever you last clicked. It only types a space when you're in a text field.
- The timeline's times are easier to read, and each song is its own block.
- Buttons, fields, menus and choices share one shape and one set of sizes on every screen, and numbers sit in one box with their unit.
- Clips says once how many changed since they were saved, and Export shows only the presets that fit the video's shape.

**Fixed**

- When Export can't save, the reason is written next to the Save button.
- Buttons and tabs no longer keep a white outline after you click them. Moving with Tab still shows where you are.
- On a small open clip, a long camera name no longer covers the DJ.
- Color's bar stays on one line in a small window. "Warn on clipping" moved to the View menu.

## 1.0.67 (2026-12-30)

- Sync now opens on all your cameras at once. Press Play to check and watch every camera against the music, from the start, middle or end of the set. Each camera says how sure the match is.
- When every camera is in time, Import's button goes straight to Drops.
- BoothSync tells you when a camera maker's color file flattens strong colored light, and one button goes back to BoothSync's own conversion. The Color screen says where a camera loses detail in strong light.
- A connected AI can now do far more: fix song names, sections and drops, set the pace of cuts, motion, detail, color files, every export option, the watermark and each clip.
- Drops open on the DJ camera more reliably, and your cuts are made again once. Locked cuts stay.
- Zooms keep the DJ's head in the frame, and a 4K camera in a 4K video now moves a little with Keep sharp on.
- Sections with the bass in full are no longer called Breakdown or Build.
- Fixed: the top bar on Import stays in place when you scroll down a long page.
- Fixed: the watermark starts in the top right on upright videos, and says which videos it is on. Export says why a fade of 0 s can't be picked.
- Fixed: an upload copy of your mix is no longer added as room sound, and track files get cleaner names.

## 1.0.66 (2026-12-30)

- Connect an AI: Claude, ChatGPT's Mac app, Cursor or Gemini CLI can now work in BoothSync for you. It can set up a project, bring in the files, make the cuts, grade the color, add clips and save the videos. Turn it on in Settings; it is off until you do.
- What an AI changes on the timeline can be undone with ⌘Z, like your own changes.
- The side panels are easier to read. Each setting is one line that says what it is set to; click the line to change it.
- Export has one-press choices for YouTube Shorts, Instagram and TikTok.
- On Color, each tool says what it changes, and has its own reset.
- You can turn the watermark on or off from a clip's own panel.
- Auto grade now judges faces by the people nearest the camera. People standing in the dark at the back no longer make it lift and flatten the whole picture.
- Auto grade now matches your cameras as they are shown when only some of them have a look (Punchy on one camera, say). Press Grade again on Color to get both.
- On Clips, choose Select, tick the clips you want, and pick a Length (15, 30, 45 or 60 seconds) to make them all that long at once. Each clip keeps its start, and Undo is in the message that follows.
- A clip's color now always follows the full set's, also where the clip starts partway through a cut or was re-cut to another camera.
- Typing in a text box (the artist name, a file name) no longer sets off keyboard shortcuts.
- The arrow keys always move the playhead, also right after you click a setting in a side panel.
- When the Next button at the top is off, it now says why on one line ("Waiting for sync") in place of the two cramped lines.

## 1.0.59 (2026-12-29)

- BoothSync finds many more drops by itself, including ones after short breakdowns or a quick breath before the beat.
- Drops with unsure timing are now shown for you to check instead of being hidden.
- Your music is analyzed again once when you open a project. Your own drops and locked cuts stay.
- This update downloads BoothSync's engine again, once (about 335 MB).
- The Licenses page now says plainly what the stem model's author allows for its weights.

## 1.0.52 (2026-12-29)

- Open Recent shows your projects as soon as BoothSync starts.
- If BoothSync's engine gets stuck or won't start, the app says so and lets you restart it.
- The first download picks up where it stopped, shows when it has stalled or the disk is short, and can be canceled.
- BoothSync checks for a new version every six hours while it is open.
- Save your set's sound as WAV, M4A or MP3 without adding a camera.
- Stopping or replacing a camera's color file can be undone.
- Fixed: changing how a camera was filmed on the Color step did nothing, and later changes got stuck.
- Export opens right away on a new project.
- Finding the beat in a long set uses far less memory.
- Exports no longer fill your export folder with temporary files while they save.
- Camera lengths in Premiere, Resolve and Final Cut files now match the picture exactly.
- Long project and camera names now show in full.
- When Next or another button is off, the reason is written right under it.
- With many cameras, the Cuts and Motion rows stay in view on every step.
- You can undo changes to how a camera was filmed, its color file and its color match.
- An export for Premiere, Resolve or Final Cut that waits on graded clips now finishes on any screen.
- Projects always open on their next step.
- Advanced video settings use plain words, with the technical term beside each.
- Steps that need a camera say so and take you to Import.
- Motion's "Try again" now sends your change again.
- Motion follows the DJ you picked.
- BoothSync tells you when your cuts are out of date because it has since found the people in your cameras.
- A camera that only filmed before or after the music no longer ends up in your cuts.
- Going to Sync and back keeps your place in the set.
- You get a notification when a video is saved for a project you don't have open.
- You can undo a song name taken from the online lookup.
- Clearer messages when a disk is full, the music analysis failed, or no camera is in time yet.
- Moved or renamed your footage or music? Press Locate and pick the folder, and BoothSync finds it again. Your files are never changed.
- BoothSync now says when a file was moved or deleted, and no longer asks you to connect a drive that is already connected.
- Settings has the same Looks as Cuts, including your own, and new projects start with the one you pick.
- The shot plan "Club" is now called "Standard", so it isn't confused with the Club Look.
- Undo works on Sync: Command-Z takes back a move.
- When Look up online can't look up a song, it says why.
- Fixed a drop losing its selection if you picked it while a change was saving.
- A hung drive or video tool no longer blocks a job forever.
- Every export says what it left out, and a drive lost mid-export no longer leaves a cut-short file behind.
- Odd characters in names no longer break Premiere, Final Cut, subtitle, tracklist or chapter files.
- MP4 fades now match the fades Premiere and Resolve get.
- Times past an hour show as h:mm:ss.
- A recording that isn't from the set is no longer given a guessed place.
- This update downloads the engine again once.
- On Color, every camera stays in view at any window size. The tiles shrink to fit, so no camera is hidden off the bottom.
- The Camera menu lists every camera by name, and keys 1–9 pick cameras. It used to stop at 6.
- Camera, room and project names can all be up to 120 characters.
- Sets that change tempo a lot now get cuts all the way through.
- Drops open on the DJ's camera more often, and verses and hooks each have their own rhythm. Your cuts are made again once; locked cuts stay.
- Locking a cut no longer changes songs further on.
- "Add a clip for every drop" no longer makes near-copies or clips that are too short.
- The Licenses page now lists the PyInstaller bootloader, bzip2 and FFTPACK.
- Menus, pop-ups and timeline marks work better with the keyboard and with VoiceOver, and faint text is easier to read.
- Saving clips, an export and a sync no longer show 100% before they finish.
- If a drive drops out for a moment, your screen and undo history are still there when it comes back.
- Undo now covers project size, frame rate and how a camera was filmed.
- Buttons use one name per action, and messages say what went wrong once.
- "Try again" after a failed re-cut now repeats exactly what failed, instead of re-cutting the whole set.
- A problem on one clip no longer shows up on the next clip you open.
- Esc now cancels any drag, and switching away from BoothSync mid-drag no longer saves it.
- A cut's edge stops at the shortest cut BoothSync allows, so a drag is no longer lost.
- Holding a camera number key, Space, P or T no longer repeats the action, and quick presses on a cut's edge all count.
- Show in Finder no longer says it failed when it worked.
- Clicking the choice that is already picked under Music or Room sound no longer flips it.
- Export now says when the music analysis failed, with a way to try again, instead of waiting forever.
- You get a Mac notification when a video, sound file or graded clips finish saving.
- The color preview says when it can't be shown, and a song map change that won't save can be discarded.
- Times past an hour read 1:01:05, dates read Jan 5, 2026, and several counts and labels read right.
- A project or look in a folder with an apostrophe in its name now exports with its color.
- A fade no longer dips to black partway when it crosses a cut.
- Saving sound only no longer writes silence when a file is missing, and a video with no picture is refused instead of saved black.
- A camera file that was only half copied is called out beside the saved video.
- Tidying the cuts no longer removes or changes cuts you locked or made by hand.
- Short recordings that match everywhere they can now pass the sync check.
- One damaged project no longer empties the Projects list, and each project keeps a backup of its last good save.
- A full disk now says the disk is full instead of "offline", and a set with silent music can be exported.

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
