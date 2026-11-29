import {createHash} from 'node:crypto';
import {importPKCS8,SignJWT} from 'jose';
import {z} from 'zod';

const packageName = 'com.urbonix.gita';
const tokenUrl = 'https://oauth2.googleapis.com/token';
const scope = 'https://www.googleapis.com/auth/androidpublisher';
const validProductId = /^[a-z0-9][a-z0-9_.]{0,149}$/;
const purchaseInput = z.object({productId:z.string().min(1).max(150),purchaseToken:z.string().min(1).max(4096)});

export function registerGooglePlay(app,{env,auth,fail,userCollection}) {
  const products = {weekly:env.GOOGLE_PLAY_7_DAY_PRODUCT_ID?.trim(),monthly:env.GOOGLE_PLAY_30_DAY_PRODUCT_ID?.trim()};
  const configured = Object.values(products).every(id => id && validProductId.test(id)) && products.weekly!==products.monthly &&
    env.GOOGLE_PLAY_CLIENT_EMAIL && env.GOOGLE_PLAY_PRIVATE_KEY;
  const accountId = user => createHash('sha256').update(packageName+':'+user._id).digest('hex');
  let accessToken;
  let tokenExpiresAt = 0;

  async function publisher(path,method='GET') {
    if (Date.now()>=tokenExpiresAt) {
      const key = await importPKCS8(env.GOOGLE_PLAY_PRIVATE_KEY.replace(/\\n/g,'\n'),'RS256');
      const assertion = await new SignJWT({scope}).setProtectedHeader({alg:'RS256'})
        .setIssuer(env.GOOGLE_PLAY_CLIENT_EMAIL).setAudience(tokenUrl).setIssuedAt().setExpirationTime('1h').sign(key);
      const response = await fetch(tokenUrl,{method:'POST',signal:AbortSignal.timeout(8000),
        body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion})});
      if (!response.ok) throw fail(502,'Google Play authorization failed.');
      const data = await response.json();
      accessToken = data.access_token;
      tokenExpiresAt = Date.now()+(data.expires_in-60)*1000;
    }
    return fetch('https://androidpublisher.googleapis.com/androidpublisher/v3/applications/'+packageName+path,
      {method,headers:{Authorization:'Bearer '+accessToken},signal:AbortSignal.timeout(8000)});
  }

  function requireBillingAccount(req) {
    if (!configured) throw fail(503,'Google Play billing is unavailable.');
    if (!req.user.firebaseUid) throw fail(403,'Sign in with Google to use Google Play billing.');
  }

  app.get('/billing/google-play',auth,(req,res) => {
    requireBillingAccount(req);
    res.set('Cache-Control','no-store').json({products,accountId:accountId(req.user)});
  });

  async function subscription(purchaseToken) {
    const response = await publisher('/purchases/subscriptionsv2/tokens/'+encodeURIComponent(purchaseToken));
    if ([400,404,410].includes(response.status)) return null;
    if (!response.ok) throw fail(502,'Google Play could not verify this subscription. Try again.');
    return response.json();
  }

  async function sync(user,productId,purchaseToken) {
    const planDays = productId===products.weekly ? 7 : productId===products.monthly ? 30 : 0;
    if (!planDays) throw fail(400,'This Google Play subscription is unavailable.');
    const checkedAt = new Date();
    const _id = createHash('sha256').update(purchaseToken).digest('hex');
    const passes = userCollection('playPasses');
    const filter = {_id,userId:user._id,productId};
    const purchase = await subscription(purchaseToken);
    if (purchase && purchase.externalAccountIdentifiers?.obfuscatedExternalAccountId!==accountId(user)) {
      throw fail(403,'This subscription belongs to a different Bhagwad Gita account.');
    }
    if (purchase?.subscriptionState==='SUBSCRIPTION_STATE_PENDING') {
      throw fail(409,'Your Google Play payment is pending.');
    }
    const expiries = (purchase?.lineItems ?? []).filter(item => item.productId===productId)
      .map(item => Date.parse(item.expiryTime)).filter(Number.isFinite);
    const expiresAt = new Date(Math.max(0,...expiries));
    const active = expiresAt>checkedAt && [
      'SUBSCRIPTION_STATE_ACTIVE','SUBSCRIPTION_STATE_IN_GRACE_PERIOD','SUBSCRIPTION_STATE_CANCELED'
    ].includes(purchase?.subscriptionState);
    const current = {...filter,$or:[{checkedAt:{$exists:false}},{checkedAt:{$lte:checkedAt}}]};
    if (!active) {
      await passes.updateOne(current,{$set:{active:false,checkedAt}});
      throw fail(400,'This Google Play subscription does not currently grant access.');
    }

    if (purchase.acknowledgementState!=='ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED') {
      const path = '/purchases/subscriptions/'+encodeURIComponent(productId)+'/tokens/'+encodeURIComponent(purchaseToken);
      const acknowledged = await publisher(path+':acknowledge','POST');
      if (!acknowledged.ok &&
        (await subscription(purchaseToken))?.acknowledgementState!=='ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED') {
        throw fail(502,'Google Play could not confirm your subscription. Restore purchases to retry.');
      }
    }

    await passes.updateOne(current,{$set:{planDays,expiresAt,active,checkedAt,purchaseToken}},{upsert:true}).catch(error => {
      if (error.code!==11000) throw error;
    });
    const saved = await passes.findOne(filter);
    if (!saved?.active) throw fail(409,'This subscription cannot currently be applied to your account.');
    return {expiresAt:saved.expiresAt,planDays:saved.planDays};
  }

  app.post('/billing/google-play/verify',auth,async (req,res) => {
    requireBillingAccount(req);
    const {productId,purchaseToken} = purchaseInput.parse(req.body);
    const access = await sync(req.user,productId,purchaseToken);
    res.set('Cache-Control','no-store').json(access);
  });

  return async function refreshSubscriptions(user,now) {
    if (!configured) return;
    const stale = await userCollection('playPasses').find({
      userId:user._id,productId:{$in:Object.values(products)},purchaseToken:{$exists:true},
      checkedAt:{$lt:new Date(now.getTime()-5*60000)}
    }).sort({checkedAt:1}).limit(4).toArray();
    await Promise.allSettled(stale.map(({productId,purchaseToken}) => sync(user,productId,purchaseToken)));
  };
}
