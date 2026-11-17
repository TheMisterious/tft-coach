# CoachV: Overwolf store listing

Field-by-field values for the Overwolf developer console listing form. Built from the 0.2.5 build (branch `claude/letter-rewrite-coachv-d9a2f6`).

| Form field | Value |
|---|---|
| Short description (max 180) | [short-description.txt](short-description.txt): 167 chars |
| Full description (max 5000) | [full-description.txt](full-description.txt): about 2,950 chars |
| Main download button | App version |
| About the creator (max 720) | [creator-and-links.txt](creator-and-links.txt): 497 chars |
| Social links | `https://github.com/TheMisterious/tft-coach` (optional) |
| Support link (max 255) | `mailto:nothingmore0101@gmail.com`, or the GitHub issues page |
| App icon (55×55 PNG) | [assets/app-icon-55x55.png](assets/app-icon-55x55.png) |
| Tile image (258×198 JPG, 72 PPI) | [assets/tile-258x198.jpg](assets/tile-258x198.jpg) |
| Hero image (1920×560 PNG) | [assets/hero-1920x560.png](assets/hero-1920x560.png) |
| Creator tile (400×320 PNG) | [assets/creator-tile-400x320.png](assets/creator-tile-400x320.png) |
| Video URLs | none (optional) |
| Screenshots (1200×675) | [assets/screenshots/](assets/screenshots/): JPG at quality 95, upload in numbered order |

## Notes

- Screenshots come from `overwolf-submission/screenshots/0.2.5` (1280×800). They are cropped to the app area above the ad slot, then scaled to 1200×675.
- The hero image keeps its left half empty because the store places the app name, icon and download button over that side.
- The description says the app makes no network calls except Overwolf's ad SDK. That matches 0.2.5, where `src/` fetches only bundled `/data/` files and `owads.min.js`. If a later build adds Data Dragon or another service, update the Privacy section.
