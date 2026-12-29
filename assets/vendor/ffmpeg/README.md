# Vendored @ffmpeg/ffmpeg 0.12.10 (MIT)

Unmodified copy of `@ffmpeg/ffmpeg@0.12.10/dist/esm`.

Hosted here, not loaded from a CDN, because the library starts a module
Worker from `./worker.js` relative to itself. Browsers refuse to start a
Worker from another origin, so a CDN copy fails on any site that isn't the
CDN. The WASM core (`@ffmpeg/core`) is still fetched from jsDelivr and turned
into a blob URL, which is allowed.

To update: `npm pack @ffmpeg/ffmpeg@<version>` and copy `package/dist/esm/*.js` here.
