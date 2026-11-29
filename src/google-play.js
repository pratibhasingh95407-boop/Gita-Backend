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

  app.post('/billing/google-play/verify',auth,async (req,res) => {
    requireBillingAccount(req);
    const {productId,purchaseToken} = purchaseInput.parse(req.body);
    const planDays = productId===products.weekly ? 7 : productId===products.monthly ? 30 : 0;
    if (!planDays) throw fail(400,'This Google Play product is unavailable.');
    const path = '/purchases/products/'+encodeURIComponent(productId)+'/tokens/'+encodeURIComponent(purchaseToken);
    const response = await publisher(path);
    if ([400,404,410].includes(response.status)) throw fail(400,'Google Play could not find this purchase.');
    if (!response.ok) throw fail(502,'Google Play could not verify this purchase. Try again.');
    const purchase = await response.json();
    if (purchase.obfuscatedExternalAccountId!==accountId(req.user)) {
      throw fail(403,'This purchase belongs to a different Bhagwad Gita account.');
    }
    const _id = createHash('sha256').update(purchaseToken).digest('hex');
    const passes = userCollection('playPasses');
    const filter = {_id,userId:req.user._id,productId};
    if (purchase.purchaseState===2) throw fail(409,'Your Google Play payment is pending.');
    if (purchase.purchaseState===1 || purchase.refundableQuantity===0) {
      await passes.updateOne(filter,{$set:{active:false}});
      throw fail(400,'This Google Play purchase was canceled or refunded.');
    }
    if (purchase.purchaseState!==0 || (purchase.quantity ?? 1)!==1 ||
      (purchase.productId && purchase.productId!==productId) ||
      ![0,1].includes(purchase.consumptionState)) {
      throw fail(400,'This Google Play purchase is invalid or has been refunded.');
    }
    const purchasedAt = Number(purchase.purchaseTimeMillis);
    if (!Number.isSafeInteger(purchasedAt) || purchasedAt<=0 || purchasedAt>Date.now()+60000) {
      throw fail(502,'Google Play returned an invalid purchase date.');
    }
    const expiresAt = new Date(purchasedAt+planDays*86400000);
    if (purchase.consumptionState===0) {
      await passes.updateOne(filter,{$setOnInsert:{planDays,expiresAt}},{upsert:true}).catch(error => {
        if (error.code!==11000) throw error;
      });
    }
    if (!await passes.findOne(filter)) throw fail(409,'This purchase cannot be applied to your account.');
    if (purchase.consumptionState===0) {
      const consumed = await publisher(path+':consume','POST');
      if (!consumed.ok) {
        const retry = await publisher(path);
        if (!retry.ok || (await retry.json()).consumptionState!==1) {
          throw fail(502,'Google Play could not finalize your purchase. Restore purchases to retry.');
        }
      }
    }
    await passes.updateOne(filter,{$set:{active:true}});
    res.set('Cache-Control','no-store').json({expiresAt,planDays});
  });
}
