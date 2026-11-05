# Booking Desk

An Android app for short-stay hosts: today's arrivals and departures, all bookings, a direct-booking form, and one-tap Call, WhatsApp and Airbnb Message.

The app holds no data. Each person signs in with their own Google account and opens their own Google Sheet. Nothing about any host, guest or sheet is in this code.

## Download

[booking-desk.apk (latest build)](https://github.com/47sharmamanu/Booking-Desk/releases/latest/download/booking-desk.apk)

While the app's Google sign-in is in testing, only accounts added as test users can sign in.

## How it works on the phone

1. **Sign in with Google** (first launch only). Pick an account from the phone's account list.
2. **Choose your sheet**: a list of the Google Sheets in that account, newest first, with search. The app checks the sheet has the tabs below.
3. **Loading**, then the app: Today, Bookings and New booking.
4. **Settings** (gear icon on Today): signed-in account, Switch, Sign out, the sheet in use, Change, and your access level.

The app syncs when it opens, when you come back to it, when you pull down, and after every save. If your account can only view the sheet, New booking and editing are hidden and a "View only" label shows.

**Google permissions the app asks for:** read and edit Google Sheets you can open (`spreadsheets`), and see the names of your Drive files so it can list your sheets (`drive.metadata.readonly`). It can't read any other file's contents.

## The sheet

The sheet needs two tabs:

- **Bookings**, columns A to T: Booking ID, Source, Flat, Guest, Phone, Guests, Check-in, Check-out, Nights, Total incl. GST, GST, Price excl. GST, Airbnb fee, Earnings excl. GST, TDS withheld, Adjustments, Status, Airbnb code, Notes, Airbnb thread. Newest check-in first.
- **Payments**, columns A to J (direct-booking payments).

Anyone using the app needs the sheet shared with their Google account: Viewer to look, Editor to add or change bookings.

## How it's built

- `app/src/main/assets/index.html`: the screens.
- `app/src/main/assets/bridge.js`: Google Sheets and Drive calls, and the sign-in, choose-sheet and loading screens.
- `app/src/main/java/.../MainActivity.kt`: account chooser and Google sign-in, and handing calls and links to the phone's apps.
- Every push to `main` builds a signed APK with GitHub Actions and publishes it as a release. The signing key is stored only in the repo's Actions secrets.
