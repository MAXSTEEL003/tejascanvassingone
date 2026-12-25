# Google sign-in preview

Use a dedicated Firebase project containing `-staging` in its project ID. Never import production data or keys. Create a Web app and enable Authentication → Sign-in method → Google with a support email. Add localhost under Authentication → Settings → Authorized domains. If OAuth is in Testing, add the approved admin as a test user. Use an account already authorized by the app and Firestore rules.

Create the (default) Firestore database in locked mode. Before dashboard testing, review and publish this branch's firestore.rules only to the staging project with explicit approval. No Firebase Admin private key is required for browser Google sign-in. Admin SDK operations such as custom token creation remain separate.

In the shared Codex environment settings, persist the following variables from the staging Web app's SDK config. Use all three from the same project. Firebase Web settings are visible to browsers. Never enter service account JSON or OAuth client secrets.

| Variable | Web config field |
|---|---|
| PREVIEW_FIREBASE_PROJECT_ID | projectId |
| PREVIEW_FIREBASE_APP_ID | appId |
| PREVIEW_FIREBASE_API_KEY | apiKey |

Allow www.googleapis.com and identitytoolkit.googleapis.com in the environment's additional allowed domains for backend verification. The browser must reach apis.google.com, accounts.google.com, the project's firebaseapp.com domain, identitytoolkit.googleapis.com, securetoken.googleapis.com and firestore.googleapis.com. Use a normal desktop browser allowing popups. Refresh the environment after settings changes.

## Every session

1. Run `npm run dev:staging -- --check` for local configuration validation. This cannot confirm ownership, provider settings or connectivity. Do not print values.
2. Run `npm run dev:staging` from a checkout without dotenv files. Verify /livez reports the intended project, preview isolation and dry-run delivery. Use synthetic data only.
3. Forward 4175 to localhost port 4175 using the current Cloud SSH instructions. Open http://localhost:4175/login?portal=admin in Chrome or Edge. The user completes Google consent. Verify dashboard access and logout. Never reuse a production origin or browser session for staging.
4. If configuration is missing, keep the emulator available and report only missing steps. Never enable live messaging or deploy.
