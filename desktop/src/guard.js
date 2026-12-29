// What a window's pages may reach: BoothSync's own pages, the user's browser for any other link, and nothing of the
// Mac they don't need (test/guard.test.js).
"use strict";
const { allowPermission, sameOrigin } = require("./rules");

/** Only BoothSync's own pages in a window; any other link opens in the user's browser. */
function guard(w, { origin, openExternal }) {
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) openExternal(url);
    return { action: "deny" };
  });
  w.webContents.on("will-navigate", (e, url) => {
    if (sameOrigin(url, origin())) return;
    e.preventDefault();
    if (/^https?:/.test(url)) openExternal(url);
  });
}

/** No camera, microphone, location, notifications of their own. */
function lockDown(ses, origin) {
  ses.setPermissionRequestHandler((wc, permission, done, details) => done(allowPermission(permission, details?.requestingUrl || wc?.getURL() || "", origin())));
  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) => allowPermission(permission, requestingOrigin, origin()));
}

module.exports = { guard, lockDown };
