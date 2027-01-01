# Using BoothSync

BoothSync turns a DJ set filmed on several cameras into one finished video, plus vertical clips. You work through eight steps, left to right along the top of the window: **Import, Sync, Drops, Cuts, Motion, Color, Clips, Export**. The **Next** button at the top right takes you on.

Most of the work is done for you. The shortest route is: add your files, check the sync, answer the drops, then go to **Export** and save.

## Before you start

- A Mac with Apple silicon (M1 or newer) on macOS 13 or later.
- The recording from your mixer, for the whole set: WAV, AIFF, FLAC or MP3.
- The files from each camera, ideally one folder per camera.
- About 2 GB of free disk space for the app and its downloads, and room for your projects (see [Disk space](#disk-space)).
- An internet connection the first time you open BoothSync, to download its engine (about 335 MB), and the first time a set is analyzed (84 MB). Each is downloaded once; a few updates bring a new engine.

[Download BoothSync](https://aaron-wickham.github.io/boothsync-releases/), drag it to Applications and open it. macOS will say it can't check the app, because it isn't signed with Apple yet. Go to System Settings › Privacy & Security and choose **Open Anyway**. You do this once for each version you install.

Your footage and your music stay on your Mac, and your recordings are never changed. [What goes online](#what-goes-online) lists the rest.

## 1. Import

Choose **New set** and drop in the folder that holds the set. (Several sets in one long recording? Choose **New event**: [A whole event with several sets](#a-whole-event-with-several-sets).) BoothSync sorts it into music, cameras, room sound and track files. Untick anything you don't want, then press **Start import**.

You can also add things one by one: **Choose music…**, **Add camera**, **Add room sound**.

- **What each camera shows.** Pick a role for each one: Wide, Decks, DJ face, Crowd, Booth side, Behind the DJ, or your own. The cut uses these to decide who is on screen.
- **How it's held.** Fixed, Handheld or Gimbal.
- **A file on the wrong camera.** Open that camera's **Details** and use **Move to**.
- **Room sound.** This is a separate recorder in the room, such as a Zoom H5. Add it here and mix it in on Export.
- **Tracklist** (optional). Paste one track per line, or a SoundCloud playlist link. Song names then show on the timeline and in your YouTube chapters.
- **Log footage.** If a camera filmed flat, **Filmed in** in Details shows Auto, Normal or Log. Auto is usually right. If you choose Log yourself, pick who made the camera, then the log it was set to. If the files don't say how they were filmed, the camera's row asks: check the picture and press **Yes** or **No**.
- **360 cameras.** Add the files from an Insta360 (.insv) as they are on the card, or any 360 video (an MP4 twice as wide as it is high). When the camera wrote two files for one recording, keep both in the same folder. Its card shows everything the camera saw, and **Add angle** turns one camera into up to eight. Each angle cuts, takes color and gets motion like a camera of its own. Press an angle to aim it: drag the picture, press the strip, or use the arrow keys. **Width** goes from Close to Extra wide. **Camera** holds the angle still or has it follow the DJ. If a 360 video isn't recognized, turn on **360 camera** in its Details.
- **Files it can't use.** GoPro's unstitched 360 files (.360) and RAW files are named on the camera's row with what to convert them to. A file that was cut off says where its picture stops: copy it from the card again.

Most footage plays as soon as it's imported. BoothSync also makes a light preview of each file so it plays smoothly, and you can go on to the next steps while it does. Your video is still made from the originals.

## 2. Sync

BoothSync lines every camera up with the music. A green dot and **In time** mean it is done.

With two or more cameras, Sync opens on **All cameras**: every camera at once. Press **Play to check** and watch the hands match the music. **Play from** Start, Middle or End moves the spot, and a camera that slips shows at the end. A camera's name on its picture opens that camera alone. Beside "In time", "96% sure" is how sure the match by sound is.

When every camera is in time, Import's button reads **Next: Drops** and skips this step. Sync stays in the steps at the top.

| If you see | Do this |
|---|---|
| In time | Nothing |
| Needs a look | Play it. If it matches, press **Looks right** |
| The picture is early or late | Press **Looks off?**, then **Picture is early** or **Picture is late** until it matches, then **Looks right** |
| Needs lining up | BoothSync couldn't match it. Mark the same moment on the camera and in the music, then press **These line up** |

## A whole event with several sets

When the mixer and the cameras ran all night through more than one set, bring the night in once and split it. Each set becomes a project of its own.

A recorder ends a file at about 2 GB and goes on in the next, sometimes in a new folder. Add them all, or the card's whole folder: BoothSync joins them into one recording.

1. Choose **New event** and drop in the folder with the whole night in it: the long music file and every camera. Cameras that stopped, started late or split their files are fine.
2. The steps are **Import, Sync, Sets**. BoothSync lines the cameras up once for the whole night.
3. On **Sets**, play to where the first set starts and press **New set here** (`S`). Do the same for the others. A set ends where the next one starts.
4. Name each set, and drag its edges on the timeline. When two DJs mix into each other, pull one set over the other: both keep those minutes.
5. Check each set's cameras. A camera that filmed less than a tenth of the set starts off. One that stopped for a while says how much it filmed.
6. Press **Make projects**, then **Open** on the set you want to edit first.

On **Projects** the event is one card with a tile for each set, and how far each has got. **Continue** opens the set you had open last, or the next one you haven't exported.

### Use one set's settings on the others

Once the first set looks right, the rest can start from it. After its full video is saved, Export offers **Use on other sets…**. It is also in the menu at the project's name, as **Use settings on other sets…**.

1. Pick the sets. They are all picked, except ones you already saved.
2. Switch off anything you don't want to copy: **Color, Cuts, Motion, Sound, Export, Cameras**.
3. Press **Apply**.

- Each set keeps its own songs, drops, cuts and clips. To cut a set again with the new style, press **Re-cut** in the message that follows. **Undo** brings its old cuts back too.
- Color and motion do change on cuts a set already has.
- If the room's light changes during the set, each set finds its own changes.
- **Undo** in the message takes it off every set. Later, open a set and choose **Undo settings from …** in the menu at its name.

Good to know:

- Started it as one set? When the music is longer than 2 h 30 min, Import asks if there is more than one set in it. For a shorter one, open the menu at the project's name and choose **Split into sets**.
- A set's project counts time from where the set starts. It also holds up to five minutes before and after it, so you can still move its start and end later: **Start and end** on Export.
- Your recordings are not copied. The previews are shared with the event too; on a drive that can't do that, BoothSync tells you how much room the copies need and asks first.
- A set can't be moved on the event once it has its project. To make it again, take the project off your Projects list, then press **Make again** on Sets.
- If it was one set after all, press **This is one set**.

## 3. Drops

BoothSync finds the drops in the music. Each one has a card that asks **Is this a drop?**

- Press **Yes** (`Y`) or **No** (`N`).
- **Play through** plays each drop in turn, so you can answer as you listen.
- A drop in the wrong place moves a bar at a time with **Earlier** and **Later**, or drag its flag on the timeline.
- If one is missing, press `D` as it hits.

You don't have to check them all before you go on. The cuts already follow the drops BoothSync is sure of.

### Things to check

A yellow flag with a number at the top right means BoothSync isn't sure about something: a drop that may not be one, a very short song with no name, a camera that loses detail in strong light, a cut held too long, a file that isn't synced, or a picture zoomed in too far. Press it for the list. The same flags sit on the timeline where each thing is.

Press a line and the video goes there. Under it are the buttons that fix it. **It's fine** leaves it as it is. Everything you answered is under **Checked**, and **Put it back** asks you again. **⇧N** goes to the next one.

## 4. Cuts

The first cut makes itself. Then pick a **Look**:

| Look | How it feels |
|---|---|
| Smooth | Long shots, gentle |
| Club | Faster on drops |
| Hype | Fast, flips into drops |
| DJ focus | Mostly on the DJ |

Rest the pointer on a Look to preview it on your own footage.

The lines under it hold the detail: energy, shot plan, camera mix, how often it cuts in each type of section, and style. Each says what it is set to; click one to change it. If you like what you made, **Save as my Look** keeps it for every project.

Drag along the timeline to move through the set. **Snap** (`G`) makes the drag land on drops, song starts, bars and beats. Zoom in to land on single beats, or turn Snap off to stop anywhere.

Under the cuts, each camera has a row: its color shows where the video uses it. Zoom in, rest the pointer on another cut in that row and press **Use** with the camera's name to switch that cut to it. Stripes mean the camera wasn't filming.

To change one cut, click it on the timeline:

- Pick another camera or another length.
- **Split at playhead** or **Merge with next**.
- **Re-cut** or **Shuffle…** for other versions.

On a cut from a 360 camera, open **Aim**:

- **Same as angle** looks where the angle looks. **Own aim** changes this cut only. Dragging the picture does the same.
- **Hold still** keeps one view. **Follow the DJ** turns with them. **Move** goes from a start view to an end view over the cut.
- If it follows someone else, press **Wrong person? Pick the DJ** and click the right one.

A cut you change by hand is locked, so it stays when you re-cut the rest. Click a song or a section to change only that part.

## 5. Motion

Motion is the zooms and hits. Pick a preset: Still, Subtle, Cinematic, Club, Bounce, Hype, Handheld or Strobe.

The lines under it have every number, and **Save as my preset** keeps your own. Click a song, section or cut on the timeline to give it its own motion.

**Keep the picture sharp** is on by default. It stops a camera zooming past its own detail, so a camera with no spare detail stays still.

## 6. Color

Color is where every camera gets its look. Nothing here changes your original files.

**Auto grade** is the quickest way. One press makes one camera look good and matches the others to it, on its own for each part of the set if the room's light changes. It takes about half a minute the first time. Changes you made yourself are kept. Open **Cameras matched** to pick the camera the others match, or to **Remove** it all. If it asks how a camera was filmed, answer that first.

What it sets are ordinary settings, so you can change any of them by hand. To grade by hand, pick what you are grading in the panel: the whole set, one camera, a section or one cut. Then pick a tool:

| Tool | What it does |
|---|---|
| Look | A ready-made style, and your own LUTs |
| Light | Brightness, contrast, warmth and how strong the color is. **Pick white** fixes a color cast from one click |
| Wheels | Tints the dark, middle and bright parts |
| Curves | Light and color drawn by hand, and curves for one color at a time |
| Colors | Changes one color and leaves the rest |
| Areas | Gives one part of the picture its own light |
| Detail | Sharpen, noise, grain, fade and vignette |

**Areas:** add an oval, a rectangle or a gradient, then drag it on the picture. Its knobs size and turn it. Where two overlap, the later one is on top. Turn on **Follow the DJ** and an oval or a rectangle moves with them. If nobody has looked for the DJ on that camera yet, BoothSync does it first, which takes a few minutes.

**Change over the cut:** choose **This cut**, turn it on, and give the start and the end their own grade. The color goes smoothly from one to the other.

**Before** and **Split** compare with what you filmed.

**Scopes** beside the picture show its brightness and color as you change it: Wave, RGB or Vector. **Warn on clipping** in the **View** menu puts stripes over parts that are pure white or pure black.

**Presets** in the panel's ⋯ menu holds the grades you saved. **Save as a LUT…** there saves your grade as a file other apps can use.

## 7. Clips

Clips are upright videos for Reels, TikTok and Shorts. The first time you open this step, BoothSync makes one for every drop and puts the best first.

- To save them, go on to **Export**. To save one now, use **Save** in its card's ⋯ menu, or open it and press **Save clip**.
- **Add a clip** makes one from another drop, or from any part of 15 to 60 seconds.
- Click a card to open the clip. Drag either end to change its length.
- A yellow dot on a card means the clip changed since you saved it. The top of the page says how many did.
- Clips are 9:16 unless you pick 4:5 or 1:1. They have their own presets: Shorts, Reels and TikTok.
- **Framing** is **Follow the DJ** or **Fixed**. If it follows someone else, press **Wrong person? Pick the DJ** and click the right one.

A 360 camera is aimed under **Aim** instead: open the clip and drag its picture, for all its cuts from that angle or for one cut. The picture is made in the clip's own shape, so an upright clip stays sharp.

Changes to a clip's cuts and length never touch your full set. Framing counts for that camera in every clip.

## 8. Export

1. **Pick what to save**: the full video, the clips, or both. **Not saved yet** picks the clips you haven't saved since you last changed them.
2. **Check the settings.** The full video has its own. The clips share one set.
3. **Press Save.** The bar at the bottom says how much space it takes and about how long. If something can't be saved as it is set, the reason is written there.

You see each video as it is saved, clips first. You can keep working meanwhile: it goes on in **Jobs**.

Every line in **Full video** says what it is set to. Click one to change it:

| Setting | What it does |
|---|---|
| Start and end | How much of the room to keep before and after the music. Drag the ends, or pick a time. **Watch the start** and **Watch the end** play them |
| Sound | Which microphone you hear before and after the music, and how much of the crowd stays under the whole set. The crowd is off by default |
| Fades | How the start and end fade |
| Loudness | Off keeps your music's own level. YouTube sets it for YouTube |
| YouTube text | The chapters and the description, ready to copy |
| Poster | Saves the picture at the playhead as a thumbnail |
| Video | The shape, and where the video is going. Pick **9:16** for **YouTube Shorts**, **Instagram Reels** and **TikTok**. ProRes is for more editing, and takes a lot of space |
| Watermark | Your logo on the picture. Off by default |
| File name | The name, and the sound on its own as a WAV, M4A or MP3 |
| Editor's files | The frame rate of the file for your editor, and what goes with it |

**Clips** has the shape and preset, length, watermark, crowd sound, loudness, fade out and file names. Each one counts for every clip you picked.

**All settings** opens every setting beside a real frame of your video: format, size, frame rate, bitrate or file size, sound and more. Save what you made as your own preset. **Test 10 seconds** saves a short piece from the moment on screen, so you can judge the quality before you save the whole set.

**Size and place** under Watermark opens the same window. Add an image, then drag it on the picture, drag a corner to size it, or type its size, place and opacity. A 1080p overlay on a 4K video fills the picture at 200%.

**Another shape.** When you save the full set as 9:16, 4:5 or 1:1, open **Check framing** to see what each camera shows in every song. Let it follow the DJ, or choose **Fixed** and drag it. **Fit** keeps the whole picture, with black around it. Clips use the same framing.

**Several projects.** Everything you save joins one line, so you can open another project and save that too. Each video is saved as it was when you pressed Save. The list is in **Jobs**: drag to change the order, cancel, or try one again. If you quit, the rest wait for **Continue** next time.

**HDR:** in All settings, pick HEVC or ProRes and turn on **HDR**. Lights that were filmed in log or HDR come out brighter on an HDR screen, and everything else looks as it did. The preview shows the normal picture, so save a **Test 10 seconds** and open it on an HDR screen. HDR takes longer to save.

A graded 4K video of a 43-minute set takes about 20 minutes to save on an M5 Mac. Areas, detail and colors that change over a cut take longer.

Keep the drives with your recordings connected while a video is being saved. If one goes away, the save stops and says which file is missing.

To keep editing somewhere else, open **For an editor** and choose **Export to Premiere** or **Resolve / Final Cut**. Keep your original files where they are, because the editor plays from them.

An editor can't aim inside a 360 video, so BoothSync first makes a normal, flat video of each cut from a 360 angle, with half a second extra at both ends. Keep that folder beside the export.

Your color goes along as color files beside the export, one for each color your clips have. To skip adding them, turn on **Graded clips** in Editor's files: BoothSync makes ProRes copies with the color done, and the project opens on those. They take a lot of space, so the panel says how much first.

Areas, and color that changes over a cut, can't go in a color file. Your editor gets them only with **Graded clips** on.

The Resolve / Final Cut file has not been tested inside those apps yet.

## Connect an AI

An AI app on your Mac can work in BoothSync for you: set up a project, bring in the files, fix song names, sections and drops, make the cuts, set motion, grade the color, add clips, set every export option and save the videos. It is off until you turn it on.

1. Open **Settings** and turn on **Let an AI work in BoothSync**.
2. Pick your AI and press **Copy**.
3. Paste it where the **Paste into** line says. If that file already has other servers in it, add only the `boothsync` part next to them.
4. Restart the AI app. Settings says **Connected** the first time it asks BoothSync for something.

Then ask in your own words: "Set up a project from this folder, then stop so I can check the drops."

| AI | Works |
|---|---|
| Claude (the Mac app), Claude Code, Cursor, Gemini CLI | Yes |
| ChatGPT's Mac app and Codex | Yes |
| ChatGPT in a browser | No. It can only reach servers on the internet |
| Another app | If it can start an MCP server on your Mac |

- **BoothSync has to be open.** If it is closed, the AI is told so.
- **You check the drops.** The AI is told to stop there and wait for you.
- **Undo** works on what the AI changed: `⌘Z` on the timeline, until you close BoothSync. It doesn't cover imports, sync, how a camera was filmed, moved or replaced files, or saved videos.
- **It can't** delete a file or change your recordings. It can take a project off your list or footage out of a project: the files stay where they are.
- **A maker's color file is for every project.** Choosing or removing one changes every camera filmed that way, so the AI is told to ask you first.
- **To stop it**, turn the switch off. **New key…** shuts out every app you connected before. The key is kept in the AI app's own settings file, so don't share that file.
- **What it sees.** Names, times, settings and still pictures from your set go to the company that makes the AI.
- **Folders.** To import, it can look in any folder you can open, by its path, and see the names of the video and sound files there.

## Which cameras work

Any camera that records sound, because that sound is what BoothSync lines up. It has been tested on sets filmed with two and three cameras: GoPro HERO13 Black and DJI Osmo Pocket 3.

Log footage from Sony, Canon, Nikon, Panasonic, Fujifilm, Blackmagic, Apple, Samsung and Insta360 cameras can be turned into normal color too. Those haven't been checked on real clips yet. If the color looks wrong, choose the camera maker's own color file in that camera's **Details** on Import. **Use BoothSync's conversion** takes it off again.

360 cameras work in two ways:

- **Insta360's own files (.insv)**, straight from the card. BoothSync puts the pictures of both lenses together. This is new and hasn't been checked with a file from every model yet. It suits a camera that stands still: something close to the camera can show a faint join, and the picture isn't steadied, so for a camera you carried, export it from Insta360's app instead.
- **The MP4 the camera's own app exports** (choose 360 or equirectangular, at full size).

GoPro's unstitched 360 files (.360) and RAW files have to be converted first.

The preview of a 360 video covers everything the camera saw, so it is larger: about 7 GB for each hour, against about 2 GB for another camera. All its angles share the one preview.

## Where your files are

| What | Where |
|---|---|
| Your recordings | Where you left them. BoothSync reads them there and never changes them |
| A project | In the folder you picked for it, or in `~/.boothsync/projects` if you didn't pick one. File › Show Project in Finder opens it |
| Saved videos, clips and editor files | In the project's `exports` folder, unless you chose another with **Change…** on Export or in Settings. File › Show Exports in Finder opens it |
| Settings, your Looks and presets | `~/.boothsync` |
| BoothSync's engine | `~/Library/Application Support/BoothSync` |

Folders that start with a dot are hidden. In Finder, press `⇧⌘G` and paste the path.

### Disk space

- Previews take about 2 GB for each hour of each camera.
- A 43-minute set saved in 4K is 15 to 20 GB. ProRes and **Graded clips** take much more.

### Removing BoothSync

1. Copy anything you want to keep out of your projects' `exports` folders.
2. Drag BoothSync from Applications to the Trash.
3. Delete `~/Library/Application Support/BoothSync` and `~/Library/Logs/BoothSync`.
4. Delete `~/.boothsync` only if you are done with your projects. It holds your settings and every project you didn't put somewhere else.

**Remove from BoothSync…** on a project only takes it off the list. Its folder stays where it is.

## What goes online

BoothSync never sends your footage or your music by itself. It goes online for these:

| When | What | Where |
|---|---|---|
| While it is open | Checks for a new version | GitHub |
| The first time you open it, and after a few updates | Downloads its engine (about 335 MB) | GitHub |
| The first time a set is analyzed | Downloads the model that separates the music (84 MB) | Hugging Face |
| If you add a SoundCloud link | Reads the tracklist, with your SoundCloud key if you gave one | SoundCloud |
| If you press **Look up online** | Sends your AcoustID key and, for each unnamed song, a fingerprint of its sound and a length. A fingerprint is a string of numbers, not audio | AcoustID |
| If you connect an AI | Your AI app sends what it looks at to its maker: names, settings and still pictures. BoothSync itself sends nothing | The AI's company |

**Look up online** is only there after you enter your own AcoustID key in Settings.

## Good to know

- **Undo** is `⌘Z`, and redo is `⇧⌘Z`. On Import it also brings back a camera, a file or a room sound you removed. On Sync it takes back a move. The music file has no undo.
- **Keyboard shortcuts**: press `?` to see the ones for the screen you are on.
- **Tours**: the Help button replays the short tour of each step.
- **Panels and rows**: drag the side panel by its title to move it left or right. Drag a row's bottom edge to resize it, and use its arrow to fold it.
- **Updates**: BoothSync tells you when a new version is out. Download it and drag it to Applications.

## If something goes wrong

| What you see | What to do |
|---|---|
| Offline | Connect the drive your recordings are on |
| Files were moved or deleted | Press **Locate…** and choose the files, or the folder they are in now. Your sync, cuts and clips stay as they were |
| Couldn't sync a camera | Press **Try again**, or line it up by hand |
| The first analysis fails | Check your internet connection, then press **Try again** |
| BoothSync isn't responding | Quit it and open it again |
| Something else failed | Open **Details** beside the message and copy the text. Help › Show Logs has the full log |

**Report a problem** on [GitHub](https://github.com/Aaron-Wickham/boothsync-releases/issues). Say which version you have (BoothSync › About BoothSync), what you did and what happened, and paste the text from **Details**. The page is public and logs can hold file and folder names, so read them before you attach one.
