# Reporting a security problem

Please don't open a public issue for a security problem. Use GitHub's private form instead: [Report a vulnerability](https://github.com/Aaron-Wickham/boothsync/security/advisories/new).

Say which version of BoothSync you have (BoothSync › About BoothSync), what someone could do with the problem, and how to make it happen. Leave out your own footage and project files.

Fixes go into the newest version only, so check that you have it first.

## What to know about the app

- BoothSync isn't signed with an Apple Developer ID yet. The SHA-256 checksum of each installer is at the end of its [release notes](https://github.com/Aaron-Wickham/boothsync-releases/releases).
- Its engine listens on this Mac only (`127.0.0.1`) and asks for a key made at each launch. That keeps websites out. It is not meant to keep out other programs running as the same user.
- What it sends and downloads is listed in the [user guide](docs/USER-GUIDE.md#what-goes-online).
