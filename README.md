# Sri Shanmuga Call Taxi & Cars: booking and dispatch system

Four parts that work together:

| Part | Folder | What it is |
|---|---|---|
| Backend | `backend/` | Node.js, Express, PostgreSQL, Socket.IO. Bookings, fares, driver dispatch, OTP login, reports. |
| Customer app | `mobile-customer/` | Android app (Expo / React Native) for customers: book, track and rate rides, share a trip, saved places. English and Tamil. Package `in.shanmugataxi.app`. |
| Driver app | `mobile-driver/` | Android app for drivers (register, go online, accept rides, run trips, earnings) **and for the manager**: the admin login (**Manager login**) opens a small set of screens: **Today** (the rides going on and the drivers active today, read-only; open a ride to follow it live on a map with the pickup, drop, route and the driver moving), **Drivers** (approve or reject new drivers when they join, and allocate their company vehicle), **Vehicles** (the company fleet and its RC and insurance) and **Account**. The manager does not take bookings or assign or cancel rides (that is the dispatcher's job); fares and reports are in the web panel. Package `in.shanmugataxi.driver`. |
| Office web panel | `backend/public/admin/` | A web page for the office PC, served by the backend at `/admin/`. What you see depends on who signs in (see "Office roles" below). |

The two apps are separate projects with their own package names, so they are built, published and updated separately. They share the backend and the same look, and a few files (`api.js`, `theme.js`, `i18n.js`, `components/ui.js`) are copied in both, so change them in both places.

### Office roles

There are two office logins, and the server enforces what each may do (it is not just hidden buttons):

| | **Admin** (the manager) | **Dispatcher** |
|---|---|---|
| Signs in on | Driver app (**Manager login**) and the web panel | The web panel only (the driver app refuses a dispatcher) |
| Approve or reject new drivers, allocate vehicles | Yes | No |
| Company vehicles and their documents | Yes | No |
| Fares and reports | Yes | No |
| Add, switch off and reset dispatchers | Yes (web panel, **Dispatchers** tab) | No |
| Watch rides going on and drivers active today, live map | Yes | Yes |
| Take phone bookings | **No** | Yes |
| Assign or cancel rides, fix up a finished trip | **No** | Yes |

The first admin is created by `npm run migrate` from `ADMIN_PHONE` and `ADMIN_PASSWORD`. The admin then adds dispatchers in the web panel (mobile number, name and a password of at least 8 characters) and can switch one off at any time, which signs them out at once.

Each app only lets its own accounts in. A driver's number is refused by the customer app, and a customer's number is refused by the driver app, which also never creates accounts. Office staff sign in to the driver app with **Office staff login** (phone and password, the same as the web panel). The office screens are in English.

Phone bookings keep working exactly as today: the dispatcher enters them in the web panel or in the driver app's Rides tab, and the driver gets the ride in the app.

## How a ride works

1. Customer picks a drop point in the app (or the dispatcher enters a phone booking). The server prices it from the fare rules.
2. The server offers the ride to the nearest online driver of the chosen vehicle type (within 8 km) first, giving them 8 seconds of exclusive first refusal. If they reject or ignore it, the ride opens to every other online, matching driver within range at once — whoever accepts first gets it.
3. If nobody accepts, the dispatcher panel beeps and shows the ride under **Needs a driver**. The dispatcher assigns it by hand.
4. Driver taps **I've arrived**, asks the customer for the 4-digit trip OTP, starts the trip, completes it (adding toll, parking or waiting if any) and collects cash or UPI.
5. Customer sees the driver's live location, the trip OTP, the final fare, and can rate the driver.

## Run it on your computer

You need Node.js 20 or newer and PostgreSQL 14 or newer.

```bash
# 1. Database
createdb taxi          # then create a user, or edit DATABASE_URL below

# No PostgreSQL installed, or no Administrator rights to install one as a Windows service?
#   cd backend && npm install && npm run db:start
# starts a local Postgres that lives entirely inside backend/.local-pgdata, on port 5432 with
# the taxi/taxi login DATABASE_URL already expects — no admin rights needed. Leave it running
# and skip step 1 above; everything else below is unchanged.

# 2. Backend
cd backend
npm install
cp .env.example .env   # edit DATABASE_URL, JWT_SECRET, ADMIN_PHONE, ADMIN_PASSWORD
npm run migrate        # creates tables, starter fares and the dispatcher login
npm start              # http://localhost:4000/admin/
npm test               # optional: end-to-end tests (needs a database called taxi_test)
```

Open `http://localhost:4000/admin/` and log in with `ADMIN_PHONE` / `ADMIN_PASSWORD`. Then:

1. **Fares** tab: replace the placeholder rates with your real ones.
2. **Vehicles** tab: add each company vehicle (number, type, model, RC and insurance dates) and upload its RC and insurance.
3. **Drivers** tab: add each driver with their mobile number, give them a free vehicle, upload their photo and licence and press **Approve**. See "Adding vehicles and drivers" below.
4. **Dispatchers** tab (admin only): add each person who will take phone bookings and assign rides, with their own mobile number and password. Phone bookings are entered by a dispatcher, not by the admin.

```bash
# 3. Mobile apps (each one on its own)
cd mobile-customer     # or mobile-driver
npm install
cp .env.example .env   # set EXPO_PUBLIC_API_URL: http://10.0.2.2:4000 for the Android emulator, or your PC's address, e.g. http://192.168.1.10:4000
npx expo start         # scan the QR code with Expo Go on an Android phone on the same Wi-Fi, or press "a" for the emulator
```

With `OTP_DEV_MODE=true` the apps show the OTP on screen instead of sending an SMS. Any new number works in the customer app. The driver app only accepts a driver that the office has added, or an office login (`ADMIN_PHONE` / `ADMIN_PASSWORD` under **Office staff login**).

## Adding vehicles and drivers

A driver gets in one of two ways, and **only the admin can add vehicles and approve or reject drivers**. The company owns the vehicles.

**A. The driver registers in the driver app (self-registration).** In the driver app they tap **New driver? Register here**, enter their name and phone and confirm the OTP. The app then shows an application: they type their licence number and expiry date, upload their **photo** and **driving licence** (camera photo, gallery photo, or a PDF up to 3 MB), and tap **Send for review**. The manager is alerted and finds them under **Pending** in the Drivers tab. The manager then allocates a free company vehicle, uploads its RC and insurance, and presses **Approve** or **Reject**. A rejected driver sees the reason, can fix things and send again, and goes back to Pending. Until approved, a driver cannot go online or get rides, and once approved their own details are locked (changes go through the office).

**B. The office adds the driver.** The steps below.


1. Check the originals in person (licence, RC, insurance, and the driver's face against the photo).
2. **Vehicles** tab, **Add a vehicle**: number, type, model, seats and the RC and insurance expiry dates. Upload the RC book and the insurance (JPG, PNG or PDF, up to 3 MB each). A vehicle can be used by one driver at a time.
3. **Drivers** tab, **Add a driver**: name, mobile, one of the **free vehicles**, licence number and licence expiry. The driver is created **not approved**. They can log in, but they cannot go online or get rides.
4. Upload the driver's photo and licence.
5. Press **Approve**, or **Reject** if the driver should not be taken on (with an optional reason the driver sees). Only the admin (the manager, signed in to the driver app's **Manager login** or the web panel) can do either. Reject is only for a driver who has never been approved; someone approved before is suspended instead, and a rejected driver can still be approved later. The server refuses unless the driver has a vehicle, all four documents are uploaded (photo and licence on the driver, RC and insurance on the vehicle), the licence number is filled in, and nothing has expired.
6. To move a driver to another vehicle, edit the driver and choose a different free vehicle. The old vehicle becomes free. If the new vehicle is missing a document or one has expired, the driver is suspended until it is fixed. A driver on a trip cannot be moved.
7. A vehicle that is in use cannot be retired. Move its driver first, then press **Retire**.
8. If a licence, RC or insurance expires, the server suspends the driver automatically (within 30 seconds of midnight IST) and they go offline. Update the date after it is renewed and press Approve again.
9. **Suspend** removes a driver from dispatch immediately, unless they are on a ride.

Every add, document upload, vehicle change, approval and suspension is recorded with the admin who did it.
Documents are stored in the database, so your daily `pg_dump` backs them up. Only the dispatcher login can view them.

When upgrading from a version without vehicles, `npm run migrate` turns each existing driver's vehicle details into a vehicle allocated to that driver and moves their RC and insurance files over. Nothing needs re-entering.

## Sharing a trip with family

On the ride screen the customer taps **Share trip with family**. The phone's share sheet opens with a link (for example `https://your-server/t/Ka9_xBF...`). Anyone with the link can follow the trip on a map with no app and no login:

- They see the driver's first name, the vehicle and number plate, the pickup and drop, and the car moving live.
- They never see phone numbers, the trip OTP, the fare, or the customer's full name.
- The link is 24 random characters and works only for that one trip. The customer can press **Stop sharing** to switch it off, and it stops working `SHARE_LINGER_HOURS` (default 2) after the trip ends.

Set `PUBLIC_URL` in `backend/.env` to your server's public address so the links are correct. Without it the app builds the link from the address it already uses, which only works for people on the same network.

## Put it live

Step by step, with the nginx, pm2, backup and update files: **[deploy/DEPLOY.md](deploy/DEPLOY.md)**. The table below is the short version.

**Account deletion** (required by Google Play): customers and drivers can delete their account from the Account tab in either app, or on the public page `/delete-account` (link this URL in the Play Console). A one-time code sent to the phone proves ownership. Name, phone, saved places and driver documents are removed; past trips are kept without name or number.

| What | Notes |
|---|---|
| Server | A small VPS in India (for example a Mumbai region) runs everything. Use `pm2` to keep the backend running and nginx with a free Let's Encrypt certificate in front of it. Release builds of the app need `https://`. |
| Database | PostgreSQL on the same server is fine to start. Set up a daily backup (`pg_dump`). |
| Environment | Set `NODE_ENV=production`, a long random `JWT_SECRET`, and `OTP_DEV_MODE=false`. The server refuses to start in production otherwise. |
| SMS OTP | Create a MSG91 account. Indian SMS needs DLT registration of your sender ID and OTP template, which takes a few days. Put `MSG91_AUTH_KEY` and `MSG91_TEMPLATE_ID` in `.env`. |
| Maps | See below. |
| Android build | In each app folder: `npm i -g eas-cli && eas build -p android --profile preview` gives an APK you can share directly. Use `--profile production` for the Play Store bundle. Change `android.package` in that app's `app.config.js` first. It cannot be changed after publishing. The driver app has no EAS project yet: run `eas init` in `mobile-driver` once, which adds its `projectId`. |

### Push notifications (Firebase)

Push is what makes a ride offer ring on a driver's phone when the app is closed or the screen is locked. It is built and switched off until you do this once (about 15 minutes, free):

1. **Decide the package names first.** Each app has its own `android.package` in its `app.config.js` (customer `in.shanmugataxi.app`, driver `in.shanmugataxi.driver`). Firebase, the Play Store and the build all use them, and they cannot change after you publish. They do not have to be domains you own.
2. **Create the project.** In the Firebase console (console.firebase.google.com) choose Add project. Turn off Google Analytics, you do not need it.
3. **Add both Android apps.** Project overview, Add app, Android, once for each package name, typed exactly. Skip the SHA-1 and the other steps. Download **google-services.json** (it lists both apps) and save the same file as `mobile-customer/google-services.json` and `mobile-driver/google-services.json`. An app whose package is not in the file is built without push instead of failing. **The current file only has the customer package, so the driver app has no push until you add its Android app and download the file again.** The driver app is the one that needs push most (ride offers while the phone is locked).
4. **Get the server key.** Project settings, Service accounts, Generate new private key. Save the file somewhere safe on the server, for example `/etc/shanmuga/firebase.json`, and set `FIREBASE_SERVICE_ACCOUNT=/etc/shanmuga/firebase.json` in `backend/.env`.
5. **Check both files.** In `backend` run `npm run check-push`. It confirms the key is valid, that both files belong to the same Firebase project, and that the package name matches the app.
6. **Build the app**: `cd mobile-driver && eas build -p android --profile preview` (and the same in `mobile-customer`). For EAS, add google-services.json as a file secret and point `GOOGLE_SERVICES_JSON` at it. Push does not work in Expo Go.
7. **Send a test.** Install the APK, log in on the phone, then on the server get its token: `psql taxi -c "SELECT token FROM push_tokens ORDER BY updated_at DESC LIMIT 1"`. Run `npm run check-push -- <that token>`. The phone should show "Push notifications are working" with the app closed.
8. Restart the backend. Its log says "Push notifications: on".

Never commit google-services.json or the service-account file (both are in `.gitignore`). Anyone with the service-account key can send notifications to all your users.

What gets pushed: a ride offer to the driver (it expires with the 20-second offer), a ride the office assigns, "driver on the way" and "driver arrived" (with the trip code) to the customer, trip complete, and cancellations. Each one is sent in the recipient's saved language (`users.language`, Tamil by default, English if they picked it in the app's Account tab). Addresses and driver-entered cancellation reasons stay as typed, since those are free text. As with the rest of the app, the Tamil wording should be checked by a native speaker before launch.

### Maps and cost

The backend picks its routing source from `.env`:

- **No key (default):** straight-line distance × 1.35. Free, but fares can be off by 10 to 20 percent on winding roads. Fine for testing only.
- `ROUTING_PROVIDER=osrm`: real road distance from OpenStreetMap data. The public demo server is for testing. Self-host it for production.
- `GOOGLE_MAPS_API_KEY=...`: Google Distance Matrix for distance and Places for search. Most accurate for Tamil Nadu roads and landmarks, and billed per request after the free monthly credit. Check Google's current pricing page before launch.

The customer and driver apps draw their maps with Google Maps SDK for Android, which needs `GOOGLE_MAPS_ANDROID_KEY` in `mobile/.env` at build time. Restrict both keys in Google Cloud (by app package and SHA-1 for the Android key, by server IP for the server key).

The dispatcher map uses OpenStreetMap tiles, which is fine for one or two office screens.

## What is NOT built yet

Being straight about the gaps, in the order I would tackle them:

1. **Tested end to end on an Android emulator, with a real Firebase project — not yet a real phone.** I built the Firebase project myself and ran full rides with the app closed and the phone locked: a ride offer pushing and ringing the driver, accept, "driver on the way", "arrived" with the trip code, trip complete, and cancellations, in both Tamil and English. Background location also checked out — a foreground service kept sending the driver's position every 10 seconds with the app backgrounded, showing the permanent "You are online" notification Android requires (the driver must choose **Allow all the time**; the app warns them if they don't). The full ride flow (book, accept, arrive, start with the code, complete with a toll charge, rate the driver), the driver document approval flow, and the dispatcher panel were all exercised against a real backend and a real PostgreSQL database this way. What only shows up on real hardware, and is still untested: whether phone makers' battery savers (Xiaomi, Oppo, Vivo, Realme are the known offenders) let the background service and push notifications survive real-world use, actual GPS accuracy, a real SIM's network switching, and how the layout looks on different screen sizes. Keep the dispatcher panel and a phone call as the safety net until you've run it on the drivers' actual phones.
2. **Online payments (Razorpay / Cashfree).** Payment is cash or UPI paid directly to the driver, and the driver confirms it when completing the trip. Nothing is charged through the app. Adding an online payment is a separate piece of work that needs your Razorpay account.
3. **Tamil text** was written by me and should be read by a native speaker.
4. **Fare rates are a starting estimate, not your real ones.** They're seeded from published Dharmapuri/Tamil Nadu call-taxi tariffs (Sep 2026), and the Fares tab now actually prices trips from them: a local trip is `base fare + per km beyond the base km, floored at the minimum fare, plus a night surcharge from 10pm to 5am`; an outstation trip is `per km, floored at a minimum km per day, plus a flat driver allowance per day`. Check them against a couple of current local operators and adjust before you rely on them for real money.
5. **Single server only.** Ride offers are tracked in memory. Run one backend process. After a restart, waiting rides are offered again automatically.
6. **Play Store requirements** you will need for each app. Only the driver app asks for background ("all the time") location, so only it needs the Play Console background-location declaration (the reason is that drivers must receive ride offers with the app closed, and you may have to upload a short video of the feature). Both need a privacy policy URL, a location-permission explanation and store listing assets. Replace the placeholder icons in `mobile-customer/assets/` and `mobile-driver/assets/` with your logos (use a different icon for the driver app so the two are easy to tell apart).
7. **Driver document checks** are done by a person. The app stores the files and blocks expired ones, but it does not read or verify the documents itself. Re-checking police verification once a year is up to you.
8. **The split apps and the office screens are new and have only been checked by bundling the code and by the backend tests** (`npm test` covers the customer/driver sign-in rules). They have not yet been run on an emulator or phone, so expect small layout or flow fixes. The office screens in the driver app are English only, and documents can be uploaded as a camera photo, a gallery photo or a PDF/image file (up to 3 MB). A stored PDF opens in the phone's PDF app. Document uploads (the new driver's photo and licence, and the manager's vehicle documents) send the file with expo-file-system's native uploader, because the JavaScript `fetch` could not send raw files reliably in Expo; this was checked end to end on an emulator with the camera and the manager then opening both files. Test it once on a real phone build too.

## Handy facts

- Ride states: `scheduled` → `requested` → `assigned` → `arrived` → `started` → `completed`, or `cancelled`. A driver who cancels before starting sends the ride back to the queue.
- Scheduled rides enter the queue 20 minutes before pickup time.
- Night surcharge applies 10 pm to 5 am (Indian time) to local trips. Set the percentage per vehicle.
- Local trips over 50 km must be booked as outstation (`LOCAL_MAX_KM`).
- Drivers who stop sending location for 10 minutes are shown offline, and a driver silent for 2 minutes is not offered new rides.
- After `MAX_OTP_ATTEMPTS` (5) wrong trip codes the ride is locked and the driver is told to call the office. Assigning the ride again from the dispatcher panel gives a fresh set of tries.
- Extra charges at the end of a trip are capped (`EXTRA_CHARGES_MAX`, `WAITING_MAX_MIN`) and saved on the ride, so the office can see what the driver added.
- A driver is never offered two rides at once. Each ride goes to the nearest driver alone for `PRIORITY_OFFER_TIMEOUT_SEC` (8s), then to every other free, matching driver in range at once for `OFFER_TIMEOUT_SEC` (20s) — first to accept wins; the rest see it disappear from their screen. If nobody free is in range, the ride quietly retries for up to 30 seconds before going to **Needs a driver**.
- A driver who cancels `DRIVER_CANCEL_LIMIT_PER_DAY` (3) assigned rides in one day is suspended the same way an expired document does: they go offline and need the office to approve them again in the Drivers tab, which shows a **Cancels today** count. This only counts a driver giving a ride back after accepting it, not the dispatcher reassigning it or a customer cancelling.
- The backend never trusts the price sent by a phone. It recalculates the fare on the server when a ride is booked.
