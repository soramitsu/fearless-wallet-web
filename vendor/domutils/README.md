# domutils 4.1.2 with the node checks of domutils 3

Six advisories (slow or stack-overflowing walks over deeply nested documents, among them
[GHSA-42h4-gpjh-8xhf](https://github.com/advisories/GHSA-42h4-gpjh-8xhf) and
[GHSA-67qx-9g9r-35qr](https://github.com/advisories/GHSA-67qx-9g9r-35qr)) cover every `domutils` up to 4.0.2,
with no fixed 3.x release as of 23 December 2026. The Firefox linter (`web-ext`, `addons-linter`, Cheerio 1.2.0)
is the only thing here that uses the package. Its parts ask for `domutils` 3 and resolve to this wrapper, which
re-exports the published 4.1.2.

domutils 4 no longer re-exports `isTag` and five other checks from `domhandler`, which `cheerio-select` 2.1.0 and
`css-select` 5 take from it, so every CSS selector failed. The wrapper adds them back from `domhandler` 6.0.1.

Remove the wrapper once Cheerio and `cheerio-select` support `domutils` 4.
