# TasteBuddy (trial)

Share favourite places to eat with friends whose taste you trust. A small web app for a 3-4 person trial, built so the data can move to the iOS app later.

- Hosting: GitHub Pages (static files, no build step)
- Sign-in: Firebase Authentication, email link (no passwords)
- Data: Cloud Firestore, protected by `firestore.rules`
- Place search: OpenStreetMap via Photon (photon.komoot.io)

## Data model
| Path | Fields | Who can read |
|---|---|---|
| `users/{uid}` | name, home {name,country,lat,lon}, invite | the person and their buddies |
| `users/{uid}/places/{id}` | name, city, country, addr, osm, lat, lon, note, createdAt, updatedAt | the person and their buddies |
| `users/{uid}/buddies/{buddyUid}` | invite, since | the person |
| `invites/{code}` | from, name, createdAt | anyone signed in who has the code |

Nothing else is stored: no contacts, no location, no search history.

## One-time Firebase setup
1. Authentication > Sign-in method: enable Email/Password and "Email link (passwordless sign-in)".
2. Authentication > Settings > Authorized domains: add `<your-github-name>.github.io`.
3. Firestore Database > Rules: paste the contents of `firestore.rules` and Publish.
4. Put the web config in `config.js`.

## Moving to the iOS app
The iOS app can use the same Firebase project with the Firebase Apple SDK, so the trial data carries over as is.
Each user can also download their own data as JSON from Settings.

## Local testing
`firebase emulators:start --project demo-tastebuddy --only auth,firestore`, serve this folder on `localhost`, and set `localStorage['tb-emu']='1'`.
