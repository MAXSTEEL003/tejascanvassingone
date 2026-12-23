import assert from 'node:assert/strict';
import { isNotificationDryRunMode, validatePreviewRecipient, isPreviewEnvironment } from '../src/utils/previewIsolation';
import { resolveFrontendFirebaseConfig } from '../src/lib/firebaseAppletConfig';
const env = {
  TEJAS_STAGE:'staging', STAGING_PROJECT_ID:'demo-stage', PREVIEW_FIREBASE_PROJECT_ID:'demo-stage',
  PREVIEW_FIREBASE_APP_ID:'demo', PREVIEW_FIREBASE_AUTH_DOMAIN:'demo-stage.firebaseapp.com',
  PREVIEW_FIREBASE_API_KEY:'test-only', STAGING_LIVE_DELIVERY:'approved', NOTIFICATION_DRY_RUN:'false',
  STAGING_ALLOWED_EMAILS:'test@example.test', STAGING_ALLOWED_PHONES:'919999900001'
};
assert.equal(isPreviewEnvironment(env),true);
assert.equal(resolveFrontendFirebaseConfig(env).projectId,'demo-stage');
assert.equal(isNotificationDryRunMode(env),false);
for (const change of [{VERCEL_ENV:'preview'},{FORCE_PREVIEW_ISOLATION:'true'},{STAGING_PROJECT_ID:'another'},{STAGING_LIVE_DELIVERY:''},{FIRESTORE_EMULATOR_HOST:'localhost:1234'}]) {
  assert.equal(isNotificationDryRunMode({...env,...change}),true);
}
for (const email of ['test@example.test,other@example.test','other@example.test','test@example.test\r\nBcc: third@example.test','']) {
  assert.equal(validatePreviewRecipient('email',email,env).allowed,false);
}
assert.equal(validatePreviewRecipient('email','test@example.test',env).allowed,true);
assert.equal(validatePreviewRecipient('whatsapp','9999900001',env).allowed,true);
assert.equal(validatePreviewRecipient('whatsapp','9999900002',env).allowed,false);
console.log('PASS: isolated project, explicit live gate, preview override and strict recipient checks');
