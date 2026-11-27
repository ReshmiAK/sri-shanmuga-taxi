# Play Store text

Paste these into the Play Console. Replace every `REPLACE-…`. Have a Tamil speaker check the Tamil lines.

URLs (after the domain is live): privacy policy `https://YOUR-DOMAIN/privacy/`, account deletion `https://YOUR-DOMAIN/delete-account/`.
Fill in the contact email, phone and address at the bottom of `backend/public/privacy/index.html`.

## Customer app: Sri Shanmuga Taxi (`in.shanmugataxi.customer`)

**Title (30):** Sri Shanmuga Taxi

**Short description (80):** Book a taxi in Dharmapuri and across Tamil Nadu. See your driver on the map.

**Full description:**
Sri Shanmuga Call Taxi & Cars, Dharmapuri. Book a car in a few taps, or choose your own driver.

- Enter pickup and drop, see the fare before you book
- Hatchback, sedan, SUV and more; local, outstation and round trips
- Nearest driver is offered your ride first; while you wait, pick from drivers nearby with their photo, rating and car
- Watch your driver arrive and follow the trip live on the map
- Share a live trip link with family
- Save Home and Work, book for later, pay cash or UPI to the driver
- Tamil and English

Need to book by phone? Call our office and we will book it for you.

**தமிழ் (குறுகிய):** தர்மபுரி மற்றும் தமிழ்நாடு முழுவதும் டாக்ஸி புக் செய்யுங்கள். ஓட்டுநரை வரைபடத்தில் பாருங்கள்.

## Driver app: Sri Shanmuga Driver (`in.shanmugataxi.driver`)

**Title:** Sri Shanmuga Driver

**Short description:** For Sri Shanmuga Taxi drivers: get ride offers, navigate, track earnings.

**Full description:**
The app for drivers of Sri Shanmuga Call Taxi & Cars.

- Register with your phone number, upload your photo and licence, and the manager approves you
- Go online to receive ride offers with pickup distance and fare
- Verify the trip with the customer's OTP, then complete and collect payment
- See your trips and earnings
- Tamil and English

Only drivers of Sri Shanmuga Call Taxi can take rides. Joining is by approval.

## Category and contact
Maps & Navigation or Travel & Local (Travel & Local is the usual choice). Contact: REPLACE-WITH-CONTACT-EMAIL, phone REPLACE-WITH-OFFICE-PHONE.

## Permissions to explain
- **Location (customer):** while using the app, to set pickup and show the driver.
- **Location (driver):** while online, including with the screen off, so customers see the driver and the nearest driver is offered rides. Google requires a prominent in-app disclosure and a short video for background location; show the "go online" screen and the notice.
- **Notifications:** ride offers and trip updates.
- **Camera / photos / files (driver):** photo and licence upload.

## Data safety form

Data is encrypted in transit (HTTPS). Users can request deletion: yes, in the app and at the deletion URL. No data is sold. No ads.

| Data type | Collected | Shared | Purpose | Optional |
|---|---|---|---|---|
| Name | yes | no | App functionality, account | no |
| Phone number | yes | yes: SMS provider (sign-in code) is a service provider, so declare as processed on our behalf; the driver and customer see each other's number | App functionality, account management | no |
| Precise location | yes | no (driver position is shown to the customer on their trip) | App functionality | no |
| Approximate location | yes | no | App functionality | no |
| Photos (driver) | yes | no | App functionality, account | no |
| Other files: licence image/PDF (driver) | yes | no | App functionality, account | no |
| Other info: licence number and expiry (driver) | yes | no | App functionality | no |
| In-app activity: trips, ratings, saved places | yes | no | App functionality | saved places yes |
| Device or other IDs: push token | yes | no (Firebase delivers it for us) | App functionality | no |

Not collected: contacts, SMS content, financial details (payment is cash or UPI directly to the driver), health, browsing history, advertising ID.

## Other forms
- **Content rating:** no violence, user-generated content or gambling; expect Everyone / 3+.
- **Ads:** none. **Target audience:** 18+.
- **App access:** reviewers cannot receive SMS. Give them a test account: a fixed OTP for a test number, or turn on a test login on the production server for that number only, and put the number and code in the Play Console "App access" box. For the driver app also give a manager test login.
- **Account deletion:** link the delete-account URL above.
- **Screenshots:** 2 or more per app, phone size; feature graphic 1024×500; icon 512×512.
