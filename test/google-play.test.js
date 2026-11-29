import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {test} from 'node:test';
import {registerGooglePlay} from '../src/google-play.js';

test('Google Play grants each purchased pass once to its bound account',async t => {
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
      else if (!row && options?.upsert) records.set(filter._id,{...filter,...update.$setOnInsert});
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
  const purchasedAt = Date.now()-1000;
  const purchases = new Map(['weekly','monthly'].map(productId => [productId,{
    productId,obfuscatedExternalAccountId:config.accountId,purchaseState:0,consumptionState:0,
    purchaseTimeMillis:String(purchasedAt)
  }]));
  let consumeCalls = 0;
  t.mock.method(globalThis,'fetch',async (url,{method}) => {
    if (url==='https://oauth2.googleapis.com/token') return Response.json({access_token:'test',expires_in:3600});
    const productId = new URL(url).pathname.split('/').at(-3);
    const purchase = purchases.get(productId);
    if (method==='POST') {
      consumeCalls++;
      purchase.consumptionState = 1;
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
  purchases.get('weekly').purchaseState = 2;
  await assert.rejects(verify('weekly'),{status:409});
  assert.equal(records.size,0);
  purchases.get('weekly').purchaseState = 0;
  const weekly = await verify('weekly');
  assert.equal(weekly.expiresAt.getTime(),purchasedAt+7*86400000);
  assert.deepEqual(await verify('weekly'),weekly);
  assert.equal(consumeCalls,1);
  const monthly = await verify('monthly');
  assert.equal(monthly.expiresAt.getTime(),purchasedAt+30*86400000);
  assert.equal(consumeCalls,2);
  assert.equal(records.size,2);
  purchases.get('weekly').purchaseState = 1;
  await assert.rejects(verify('weekly'),{status:400});
  assert.equal([...records.values()].find(row => row.productId==='weekly').active,false);
});
