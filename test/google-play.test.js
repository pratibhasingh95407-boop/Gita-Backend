import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {test} from 'node:test';
import {registerGooglePlay} from '../src/google-play.js';

test('Google Play tracks subscription renewals and revocations for the bound account',async t => {
  const handlers = new Map();
  const register = (path,_auth,handler) => handlers.set(path,handler);
  const user = {_id:'reader',firebaseUid:'firebase-reader'};
  const other = {_id:'other',firebaseUid:'firebase-other'};
  const {privateKey} = generateKeyPairSync('rsa',{modulusLength:2048,privateKeyEncoding:{type:'pkcs8',format:'pem'},
    publicKeyEncoding:{type:'spki',format:'pem'}});
  const records = new Map();
  const collection = {
    async findOne({_id,userId,productId}) {
      const row = records.get(_id);
      return row?.userId===userId && row.productId===productId ? row : null;
    },
    async updateOne(filter,update,options) {
      const row = await this.findOne(filter);
      if (row && update.$set) Object.assign(row,update.$set);
      else if (!row && options?.upsert) records.set(filter._id,{...filter,...update.$set});
    }
  };
  registerGooglePlay({get:register,post:register},{
    env:{GOOGLE_PLAY_7_DAY_PRODUCT_ID:'weekly',GOOGLE_PLAY_30_DAY_PRODUCT_ID:'monthly',
      GOOGLE_PLAY_CLIENT_EMAIL:'test@example.com',GOOGLE_PLAY_PRIVATE_KEY:privateKey},
    auth:() => {},fail:(status,message) => Object.assign(new Error(message),{status}),
    userCollection:() => collection
  });
  let body;
  const res = {set:() => res,json:value => {body = value;}};
  handlers.get('/billing/google-play')({user},res);
  const config = body;
  const expiry = new Date(Date.now()+3600000);
  const purchases = new Map(['weekly','monthly'].map(productId => [productId,{
    externalAccountIdentifiers:{obfuscatedExternalAccountId:config.accountId},
    subscriptionState:'SUBSCRIPTION_STATE_ACTIVE',acknowledgementState:'ACKNOWLEDGEMENT_STATE_PENDING',
    lineItems:[{productId,expiryTime:expiry.toISOString()}]
  }]));
  let acknowledgeCalls = 0;
  t.mock.method(globalThis,'fetch',async (url,{method}) => {
    if (url==='https://oauth2.googleapis.com/token') return Response.json({access_token:'test',expires_in:3600});
    const path = new URL(url).pathname;
    assert.match(path,method==='POST' ? /\/purchases\/subscriptions\// : /\/purchases\/subscriptionsv2\/tokens\//);
    const productId = path.split('/').at(-1).split('-token')[0];
    const purchase = purchases.get(productId);
    if (method==='POST') {
      acknowledgeCalls++;
      purchase.acknowledgementState = 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED';
      return new Response(null,{status:204});
    }
    return Response.json(purchase);
  });
  const verify = async (productId,account=user) => {
    await handlers.get('/billing/google-play/verify')(
      {user:account,body:{productId,purchaseToken:productId+'-token'}},res);
    return body;
  };
  await assert.rejects(verify('weekly',other),{status:403});
  purchases.get('weekly').subscriptionState = 'SUBSCRIPTION_STATE_PENDING';
  await assert.rejects(verify('weekly'),{status:409});
  assert.equal(records.size,0);
  purchases.get('weekly').subscriptionState = 'SUBSCRIPTION_STATE_ACTIVE';
  const weekly = await verify('weekly');
  assert.equal(weekly.expiresAt.getTime(),expiry.getTime());
  assert.deepEqual(await verify('weekly'),weekly);
  assert.equal(acknowledgeCalls,1);
  const monthly = await verify('monthly');
  assert.equal(monthly.expiresAt.getTime(),expiry.getTime());
  assert.equal(acknowledgeCalls,2);
  assert.equal(records.size,2);
  const renewal = new Date(expiry.getTime()+86400000);
  purchases.get('weekly').lineItems[0].expiryTime = renewal.toISOString();
  purchases.get('weekly').subscriptionState = 'SUBSCRIPTION_STATE_CANCELED';
  assert.equal((await verify('weekly')).expiresAt.getTime(),renewal.getTime());
  assert.equal(acknowledgeCalls,2);
  purchases.get('weekly').subscriptionState = 'SUBSCRIPTION_STATE_EXPIRED';
  await assert.rejects(verify('weekly'),{status:400});
  assert.equal([...records.values()].find(row => row.productId==='weekly').active,false);
});
