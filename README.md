# Birthday surprise

A small shop for birthday cards that people open by touch. Customers order, try a marked trial, pay, and get the finished card as a link.

- `/` the shop: choose a card, fill in the form, send the order
- `/order/` the customer's own page: trial, changes, payment, final link
- `/admin/` the shop owner's page: check, edit, approve, confirm payment
- `/card/` the finished card

On GitHub Pages this is a **practice copy**: orders stay in the visitor's own browser and nothing is sent anywhere. The real shop needs the server in `server/worker.js`, made for Cloudflare Workers with a D1 database (`wrangler.jsonc`) and one secret called `SETUP_CODE`, at least 12 characters. The setup code makes the first admin account on the admin page and can reset a forgotten password. An optional second secret, `TELEGRAM_TOKEN`, turns on Telegram alerts for new orders and receipts. Alerts hold only the order number. Admin passwords are hashed before they leave the browser, and the database keeps only a salted hash. The order rules are in `lib/core.js`. Once a day the server deletes receipts 90 days after an order is finished, and the photos, letter and song of orders nobody finished or touched for 90 days. Finished cards stay until the shop deletes them. `/privacy/` is the customers' privacy note, in Malay and English; keep it in step with `cleanUp` in `lib/core.js`. Orders, photos and receipts are kept in that database and never in this repository.

## Third-party parts

- `lib/mediabunny.js`: [Mediabunny](https://github.com/Vanilagy/mediabunny) 1.66.7, MPL-2.0 (`licenses/mediabunny-MPL-2.0.txt`).
- `lib/aac-encoder.js`: [@mediabunny/aac-encoder](https://github.com/Vanilagy/mediabunny/tree/main/packages/aac-encoder) 1.66.7, MPL-2.0. It contains an unmodified build of [FFmpeg](https://github.com/FFmpeg/FFmpeg/commit/60a2818f76dcd1fee3155b1791304af104a0fc1b)'s AAC encoder, LGPL-2.1 or later (`licenses/ffmpeg`). That package's README has the build steps.
- Fonts are loaded from Google Fonts and are not stored here.
- The 3D pictures, sample pictures and tunes were made for this project.
